//! search.rs —— 给 AI 用的排序搜索
//!
//! 和 [`crate::search_content_in_dirs`]（前端 `search_content` 命令用的那个）的
//! **三处关键区别**，每一处都是为了让 AI 拿到的结果可用：
//!
//! 1. **不提前退出**。老实现凑够 `limit` 条就 break，所以「93 个文件命中，给你
//!    前 10 条」里的这 10 条是先扫到谁算谁——基本等于随机。这里改成扫完全部
//!    再排序再截断。实测老大的知识库 825 个文件 6.8 MB，Python 全量扫一遍
//!    0.24 秒，Rust 更快，完全扫得起，没必要为了省这点时间牺牲结果质量。
//! 2. **搜文件名和标题，不只搜正文**。老实现只逐行匹配正文，一篇叫「定价策略.md」
//!    但正文里没写「定价」二字的笔记会被完全漏掉。
//! 3. **结果确定性**。老实现用 `stack.pop()` 遍历，同一个查询两次跑出来的顺序
//!    可能不同。AI 会重跑命令、会对比结果，顺序不稳定会让它以为知识库变了。
//!    这里最终按 `(score 降, path 升)` 排序，同一份数据永远同一份输出。
//!
//! **隐私是最后一道闸门**：命中之后、进结果之前逐个文件现读 frontmatter
//! （见 [`crate::frontmatter::is_private`]）。被拦下的文件既不出现在结果里，
//! 也**不计入 `total`** —— 否则「总共 93 条，给你看 92 条」本身就泄露了
//! 「有一篇你不能看的东西存在」。

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::frontmatter::{extract_h1, has_private_flag};
use crate::scope::Scope;
use crate::{IGNORED_DIR_SEGMENTS, MAX_SEARCHABLE_BYTES, MAX_SEARCH_DEPTH};

/// 扫描文件数硬上限。
///
/// 实测当前知识库 825 个文件，离这个数远得很。它的作用是「万一有人把整个
/// 硬盘导入进来，CLI 要能在有限时间内返回并**如实说自己没扫完**」，
/// 而不是悄悄给一个不完整的答案。触顶时 `capped = true`。
pub const MAX_SCAN_FILES: usize = 20_000;

/// 每个文件最多返回几条匹配行。多了对 AI 没有增量信息，只是烧 token。
pub const MAX_HITS_PER_FILE: usize = 3;

/// 摘要最多多少个字符。
const SNIPPET_CHARS: usize = 120;

// ===== 打分档位 =====
//
// 写成常量而不是散在代码里的魔法数字，为的是测试能直接钉住「档位之间的
// 相对顺序」。以后想调分值，改这里，测试会告诉你有没有把顺序弄乱。
pub const SCORE_FILENAME_EXACT: i32 = 100;
pub const SCORE_TITLE_EXACT: i32 = 90;
pub const SCORE_FILENAME_PREFIX: i32 = 80;
pub const SCORE_TITLE_PREFIX: i32 = 70;
pub const SCORE_FILENAME_CONTAINS: i32 = 60;
pub const SCORE_HEADING_CONTAINS: i32 = 50;
pub const SCORE_BODY_CONTAINS: i32 = 30;
/// 命中次数加成上限：命中 5 次和命中 50 次的相关度差别不大，
/// 不设上限的话一篇反复提到关键词的长文会把精准命中的短文挤下去。
pub const SCORE_HIT_COUNT_CAP: i32 = 5;
/// 「用户最近打开过」加成。刻意给得很小（3 分，不足以跨越任何一个档位）：
/// 它只在同档位内部起排序作用，不能让一篇仅正文命中的近期文件盖过标题精准命中的。
pub const SCORE_RECENT_BONUS: i32 = 3;

/// 是哪一部分命中的（按优先级，只报最强的那个）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MatchedIn {
    Filename,
    Title,
    Heading,
    Body,
}

impl MatchedIn {
    pub fn as_str(&self) -> &'static str {
        match self {
            MatchedIn::Filename => "filename",
            MatchedIn::Title => "title",
            MatchedIn::Heading => "heading",
            MatchedIn::Body => "body",
        }
    }
}

/// 一条正文匹配行。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LineHit {
    pub line: usize,
    pub snippet: String,
}

/// 一个命中文件。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileHit {
    pub path: String,
    pub name: String,
    pub title: Option<String>,
    pub score: i32,
    pub matched_in: MatchedIn,
    /// 正文里总共命中多少行（不受 `hits` 条数上限影响，是真实总数）
    pub hit_count: usize,
    pub hits: Vec<LineHit>,
}

/// 一次搜索的完整结果。
#[derive(Debug, Clone, Default)]
pub struct SearchOutcome {
    /// 命中的文件总数（**已扣掉被隐私拦下的**）
    pub total: usize,
    /// 实际读过内容的文件数
    pub scanned: usize,
    /// 是否因为触到 [`MAX_SCAN_FILES`] 而没扫完
    pub capped: bool,
    /// 按 (score 降, path 升) 排序后截断到 `limit` 的结果
    pub files: Vec<FileHit>,
}

/// 一个被列举到的候选文件。
struct Candidate {
    path: PathBuf,
    /// 真实路径，用来去重
    real: PathBuf,
    /// 来源：来自目录遍历还是「最近打开」
    from_recent: bool,
}

/// 排序搜索。`limit` 是**返回**多少条，不影响扫描范围。
pub fn search_ranked(scope: &Scope, query: &str, limit: usize, recent: &[PathBuf]) -> SearchOutcome {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return SearchOutcome::default();
    }

    let recent_reals: HashSet<PathBuf> = recent
        .iter()
        .map(|p| fs::canonicalize(p).unwrap_or_else(|_| p.clone()))
        .collect();

    let (candidates, capped) = collect_candidates(scope);
    let mut scanned = 0usize;
    let mut files: Vec<FileHit> = Vec::new();

    for c in candidates {
        let Ok(content) = fs::read_to_string(&c.path) else {
            continue;
        };
        scanned += 1;

        // ===== 隐私硬闸 =====
        // 放在打分之前：既省掉无谓的计算，也保证私密文件绝不进入任何统计。
        // 用 has_private_flag 而不是 is_private，是因为内容已经在手里了，
        // 没必要再读一次盘——判定逻辑完全一样，读的仍然是**文件本身的当前内容**，
        // 不是任何缓存或索引。
        if has_private_flag(&content) {
            continue;
        }

        let is_recent = c.from_recent || recent_reals.contains(&c.real);
        if let Some(hit) = score_file(&c.path, &content, &q, is_recent) {
            files.push(hit);
        }
    }

    let total = files.len();
    // 确定性排序：分数降序，同分按路径升序。后者是关键——
    // 没有它的话同分文件的相对顺序取决于目录遍历顺序，AI 重跑会看到不同结果。
    //
    // 注意「路径升序」是按 **Unicode 码位**比的，不是按拼音/笔画。所以中文文件名
    // 排出来的顺序对人来说是"乱"的（「乙」U+4E59 在「甲」U+7532 前面）。
    // 这是刻意接受的：这里要的是**稳定**，不是「好看」——给 AI 的输出只需要
    // 「同一份数据永远同一个顺序」，真正决定谁在前面的是 score。
    files.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.path.cmp(&b.path)));
    files.truncate(limit);

    SearchOutcome {
        total,
        scanned,
        capped,
        files,
    }
}

/// 只列举文件、不读内容，用于 `cathaya list`。
pub fn list_candidates(scope: &Scope) -> (Vec<(PathBuf, bool)>, bool) {
    let (cands, capped) = collect_candidates(scope);
    let mut out: Vec<(PathBuf, bool)> = cands
        .into_iter()
        .map(|c| (c.path, c.from_recent))
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    (out, capped)
}

/// 遍历范围，列出所有该搜的文本文件。返回 (候选列表, 是否触顶)。
fn collect_candidates(scope: &Scope) -> (Vec<Candidate>, bool) {
    let mut visited_dirs: HashSet<PathBuf> = HashSet::new();
    let mut seen_files: HashSet<PathBuf> = HashSet::new();
    let mut out: Vec<Candidate> = Vec::new();
    let mut capped = false;

    // 先放「最近打开」里的孤立文件。
    //
    // ⚠️ 这里**刻意**不套用目录遍历那套「跳过点开头的名字」规则：
    // 实测老大的孤立最近文件全都在 `~/.copaw/...` 这种隐藏目录下，目录遍历
    // 永远到不了它们，但用户是亲手打开过这些笔记的，理应能搜到。
    // 这个不对称是设计，不是 bug——别哪天顺手"修"掉。
    for p in &scope.loose_files {
        if !is_searchable_text(p) {
            continue;
        }
        let real = fs::canonicalize(p).unwrap_or_else(|_| p.clone());
        if !seen_files.insert(real.clone()) {
            continue;
        }
        out.push(Candidate {
            path: p.clone(),
            real,
            from_recent: true,
        });
    }

    'outer: for folder in &scope.folders {
        let mut stack: Vec<(PathBuf, usize)> = vec![(folder.clone(), 0)];
        while let Some((dir, depth)) = stack.pop() {
            if depth >= MAX_SEARCH_DEPTH {
                continue;
            }
            // 真实路径去重，防符号链接环（同 search_content_in_dirs 的做法）
            let real_dir = fs::canonicalize(&dir).unwrap_or_else(|_| dir.clone());
            if !visited_dirs.insert(real_dir) {
                continue;
            }
            let Ok(rd) = fs::read_dir(&dir) else { continue };
            for entry in rd.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with('.') {
                    continue;
                }
                // 编译产物 / 第三方托管目录不搜。老的 search_content_in_dirs 没做
                // 这一层，导入过带 node_modules 或 target 的项目文件夹就会被
                // 几万个无关文件淹掉——对 AI 检索来说这是纯噪音。
                if IGNORED_DIR_SEGMENTS.contains(&name.as_str()) {
                    continue;
                }
                let path = entry.path();
                let Some(meta) = entry.metadata().ok() else {
                    continue;
                };
                if meta.is_dir() {
                    stack.push((path, depth + 1));
                    continue;
                }
                if !is_searchable_text(&path) {
                    continue;
                }
                if meta.len() > MAX_SEARCHABLE_BYTES {
                    continue;
                }
                let real = fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
                if !seen_files.insert(real.clone()) {
                    continue;
                }
                if out.len() >= MAX_SCAN_FILES {
                    capped = true;
                    break 'outer;
                }
                out.push(Candidate {
                    path,
                    real,
                    from_recent: false,
                });
            }
        }
    }

    (out, capped)
}

/// 参与内容搜索的扩展名。
///
/// 比 [`crate::is_supported_file`] 窄：html 只读渲染、pdf 是二进制，
/// 它们能在 app 里打开，但不该被当成纯文本逐行搜。
fn is_searchable_text(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| matches!(e.to_lowercase().as_str(), "md" | "markdown" | "mdx" | "txt"))
        .unwrap_or(false)
}

/// 给一个文件打分。没有任何命中返回 `None`。
fn score_file(path: &Path, content: &str, q: &str, is_recent: bool) -> Option<FileHit> {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let stem = path
        .file_stem()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let title = extract_h1(content);
    let title_lc = title.as_ref().map(|t| t.to_lowercase());

    // ===== 逐行扫正文：收集匹配行 + 顺便看标题行 =====
    let mut hits: Vec<LineHit> = Vec::new();
    let mut hit_count = 0usize;
    let mut heading_hit = false;
    for (i, line) in content.lines().enumerate() {
        let line_lc = line.to_lowercase();
        if !line_lc.contains(q) {
            continue;
        }
        hit_count += 1;
        if line.trim_start().starts_with('#') {
            heading_hit = true;
        }
        if hits.len() < MAX_HITS_PER_FILE {
            hits.push(LineHit {
                line: i + 1,
                snippet: line.trim().chars().take(SNIPPET_CHARS).collect(),
            });
        }
    }

    // ===== 定档：取最强的那一档 =====
    let (base, matched_in) = if stem == q {
        (SCORE_FILENAME_EXACT, MatchedIn::Filename)
    } else if title_lc.as_deref() == Some(q) {
        (SCORE_TITLE_EXACT, MatchedIn::Title)
    } else if stem.starts_with(q) {
        (SCORE_FILENAME_PREFIX, MatchedIn::Filename)
    } else if title_lc.as_deref().map(|t| t.starts_with(q)).unwrap_or(false) {
        (SCORE_TITLE_PREFIX, MatchedIn::Title)
    } else if stem.contains(q) {
        (SCORE_FILENAME_CONTAINS, MatchedIn::Filename)
    } else if heading_hit {
        (SCORE_HEADING_CONTAINS, MatchedIn::Heading)
    } else if hit_count > 0 {
        (SCORE_BODY_CONTAINS, MatchedIn::Body)
    } else {
        // 文件名、标题、正文全都没命中
        return None;
    };

    let score = base
        + (hit_count as i32).min(SCORE_HIT_COUNT_CAP)
        + if is_recent { SCORE_RECENT_BONUS } else { 0 };

    Some(FileHit {
        path: path.to_string_lossy().to_string(),
        name,
        title,
        score,
        matched_in,
        hit_count,
        hits,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fx(PathBuf);

    impl Fx {
        fn new(tag: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "cathaya-search-{}-{}",
                tag,
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir_all(&p).unwrap();
            Fx(p)
        }
        fn write(&self, rel: &str, body: &str) -> PathBuf {
            let p = self.0.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(&p, body).unwrap();
            p
        }
        fn scope(&self) -> Scope {
            Scope {
                folders: vec![self.0.clone()],
                loose_files: vec![],
            }
        }
    }

    impl Drop for Fx {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn names(o: &SearchOutcome) -> Vec<&str> {
        o.files.iter().map(|f| f.name.as_str()).collect()
    }

    /// 打分档位的**相对顺序**是这个功能的核心契约：
    /// 文件名精准 > 标题精准 > 文件名前缀 > 标题前缀 > 文件名包含 > 标题行包含 > 正文包含。
    /// 造 7 个文件各命中一档，断言排出来的顺序就是这个顺序。
    #[test]
    fn score_tiers_order_results_as_designed() {
        let f = Fx::new("tiers");
        f.write("定价.md", "无关内容\n");
        f.write("甲.md", "# 定价\n无关\n");
        f.write("定价策略.md", "无关内容\n");
        f.write("乙.md", "# 定价策略\n无关\n");
        f.write("关于定价的事.md", "无关内容\n");
        f.write("丙.md", "# 甲\n## 谈谈定价\n");
        f.write("丁.md", "# 甲\n正文里提到定价两个字\n");

        let o = search_ranked(&f.scope(), "定价", 10, &[]);
        assert_eq!(o.total, 7, "7 个文件都该命中");
        assert_eq!(
            names(&o),
            vec![
                "定价.md",         // 文件名精准 100
                "甲.md",           // 标题精准 90
                "定价策略.md",     // 文件名前缀 80
                "乙.md",           // 标题前缀 70
                "关于定价的事.md", // 文件名包含 60
                "丙.md",           // 标题行包含 50
                "丁.md",           // 正文包含 30
            ]
        );
    }

    /// 只有文件名命中、正文一个字都没有的文件也必须被搜到。
    /// 这是老 search_content_in_dirs 的硬伤（它只逐行匹配正文）。
    #[test]
    fn filename_only_match_is_found() {
        let f = Fx::new("fname");
        f.write("定价策略.md", "这篇里一个关键词都没有\n");
        let o = search_ranked(&f.scope(), "定价", 10, &[]);
        assert_eq!(o.total, 1);
        assert_eq!(o.files[0].matched_in, MatchedIn::Filename);
        assert_eq!(o.files[0].hit_count, 0, "正文确实没命中");
    }

    /// 命中次数加成有上限，防止一篇反复提关键词的长文盖过精准命中的短文。
    #[test]
    fn hit_count_bonus_is_capped() {
        let f = Fx::new("cap");
        f.write("甲.md", &"提到定价\n".repeat(100));
        f.write("定价.md", "无关\n");
        let o = search_ranked(&f.scope(), "定价", 10, &[]);
        assert_eq!(
            names(&o),
            vec!["定价.md", "甲.md"],
            "文件名精准命中不该被一篇刷词长文盖过"
        );
        assert_eq!(o.files[1].hit_count, 100, "hit_count 要报真实总数");
        assert_eq!(o.files[1].hits.len(), MAX_HITS_PER_FILE, "但返回的行要截断");
    }

    /// 「最近打开」加成只在同档位内部起作用，不能跨档位。
    #[test]
    fn recent_bonus_does_not_cross_tiers() {
        let f = Fx::new("recent");
        let body_hit = f.write("甲.md", "正文提到定价\n");
        f.write("定价.md", "无关\n");
        let o = search_ranked(&f.scope(), "定价", 10, std::slice::from_ref(&body_hit));
        assert_eq!(
            names(&o),
            vec!["定价.md", "甲.md"],
            "最近打开的加成只有 3 分，不该跨越档位"
        );

        // 同档位内部：最近打开的排前面
        let f2 = Fx::new("recent2");
        f2.write("甲.md", "正文提到定价\n");
        let b = f2.write("乙.md", "正文提到定价\n");
        let o2 = search_ranked(&f2.scope(), "定价", 10, std::slice::from_ref(&b));
        assert_eq!(names(&o2), vec!["乙.md", "甲.md"], "同档位内最近打开的该靠前");
    }

    /// 同分时按路径字典序，保证 AI 重跑得到同一份输出。
    #[test]
    fn results_are_deterministic() {
        let f = Fx::new("determ");
        for n in ["e.md", "c.md", "a.md", "d.md", "b.md"] {
            f.write(n, "正文提到定价\n");
        }
        let first = names(&search_ranked(&f.scope(), "定价", 10, &[]))
            .iter()
            .map(|s| s.to_string())
            .collect::<Vec<_>>();
        assert_eq!(first, vec!["a.md", "b.md", "c.md", "d.md", "e.md"]);
        // 再跑 3 次，必须完全一样
        for _ in 0..3 {
            let again = names(&search_ranked(&f.scope(), "定价", 10, &[]))
                .iter()
                .map(|s| s.to_string())
                .collect::<Vec<_>>();
            assert_eq!(again, first, "同一查询两次结果顺序不一致");
        }
    }

    /// 截断必须发生在排序**之后**：limit=1 时拿到的应该是分最高的那个，
    /// 而不是先扫到的那个。老实现在这里是错的。
    #[test]
    fn truncation_happens_after_ranking() {
        let f = Fx::new("trunc");
        // 造一堆正文命中的低分文件，名字排在前面（遍历更可能先撞上）
        for i in 0..20 {
            f.write(&format!("aaa{:02}.md", i), "正文提到定价\n");
        }
        f.write("zzz定价.md", "无关\n"); // 文件名命中，高分，名字排最后
        let o = search_ranked(&f.scope(), "定价", 1, &[]);
        assert_eq!(o.total, 21, "total 要报真实命中总数");
        assert_eq!(names(&o), vec!["zzz定价.md"], "limit=1 该给分最高的");
    }

    /// 隐私文件不进结果，**也不计入 total**。
    /// 不计入 total 是刻意的：否则「总共 3 条只给你 2 条」本身就泄露了存在性。
    #[test]
    fn private_files_are_invisible_and_uncounted() {
        let f = Fx::new("private");
        f.write("公开A.md", "正文提到定价\n");
        f.write("公开B.md", "正文提到定价\n");
        f.write("机密.md", "---\nprivate: true\n---\n正文提到定价\n");

        let o = search_ranked(&f.scope(), "定价", 10, &[]);
        assert_eq!(names(&o), vec!["公开A.md", "公开B.md"]);
        assert_eq!(
            o.total, 2,
            "私密文件不能计入 total，否则数字差本身就是信息泄露"
        );

        // 反向确认：把标记去掉就该出现（证明不是因为别的原因搜不到）
        f.write("机密.md", "正文提到定价\n");
        let o2 = search_ranked(&f.scope(), "定价", 10, &[]);
        assert_eq!(o2.total, 3);
        assert!(names(&o2).contains(&"机密.md"));
    }

    /// 编译产物 / 第三方托管目录不搜——导入过带 node_modules 的项目文件夹时，
    /// 几万个无关文件会把 AI 的结果彻底淹掉。
    #[test]
    fn ignored_dirs_are_skipped() {
        let f = Fx::new("ignored");
        f.write("正常.md", "正文提到定价\n");
        f.write("node_modules/pkg/readme.md", "定价 定价 定价\n");
        f.write("target/doc/x.md", "定价\n");
        f.write(".git/notes.md", "定价\n");
        let o = search_ranked(&f.scope(), "定价", 10, &[]);
        assert_eq!(names(&o), vec!["正常.md"], "实际: {:?}", names(&o));
    }

    /// 孤立的「最近打开」文件即使在隐藏目录里也要搜到。
    /// 实测老大的孤立文件全在 `~/.copaw/...` 下，目录遍历永远到不了。
    #[test]
    fn loose_files_in_hidden_dirs_are_searched() {
        let f = Fx::new("hidden");
        let hidden = f.write(".copaw/工作区/复盘.md", "正文提到定价\n");
        // 目录遍历模式下搜不到（点开头目录被跳过）
        let by_walk = search_ranked(&f.scope(), "定价", 10, &[]);
        assert_eq!(by_walk.total, 0, "目录遍历本来就该跳过点开头的目录");
        // 但作为 loose_file 显式给进来就能搜到
        let scope = Scope {
            folders: vec![],
            loose_files: vec![hidden],
        };
        let o = search_ranked(&scope, "定价", 10, &[]);
        assert_eq!(o.total, 1);
        assert!(o.files[0].score >= SCORE_BODY_CONTAINS + SCORE_RECENT_BONUS);
    }

    /// 空查询返回空，不要变成「列出所有文件」。
    #[test]
    fn empty_query_matches_nothing() {
        let f = Fx::new("emptyq");
        f.write("甲.md", "内容\n");
        assert_eq!(search_ranked(&f.scope(), "", 10, &[]).total, 0);
        assert_eq!(search_ranked(&f.scope(), "   ", 10, &[]).total, 0);
    }

    /// 大小写不敏感。
    #[test]
    fn matching_is_case_insensitive() {
        let f = Fx::new("case");
        f.write("Pricing.md", "无关\n");
        f.write("甲.md", "we discuss PRICING here\n");
        let o = search_ranked(&f.scope(), "pricing", 10, &[]);
        assert_eq!(o.total, 2);
        assert_eq!(o.files[0].name, "Pricing.md");
    }

    /// 符号链接环下不能卡死，且同一个真实文件只出现一次。
    #[test]
    fn survives_symlink_loop_without_duplicates() {
        let f = Fx::new("loop");
        f.write("目标.md", "正文提到定价\n");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&f.0, f.0.join("环")).unwrap();

        let (tx, rx) = std::sync::mpsc::channel();
        let scope = f.scope();
        let h = std::thread::spawn(move || {
            tx.send(search_ranked(&scope, "定价", 50, &[])).unwrap();
        });
        let o = rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("遇到符号链接环卡死了");
        h.join().unwrap();
        assert_eq!(o.total, 1, "同一真实文件不该重复出现，实际 {:?}", names(&o));
    }

    /// 只搜纯文本；pdf/html 能在 app 里打开但不该被逐行搜。
    /// （期望顺序按 Unicode 码位：A < B）
    #[test]
    fn only_plain_text_is_searched() {
        let f = Fx::new("exts");
        f.write("A.md", "定价\n");
        f.write("B.txt", "定价\n");
        f.write("C.html", "定价\n");
        f.write("D.pdf", "定价\n");
        let o = search_ranked(&f.scope(), "定价", 10, &[]);
        assert_eq!(names(&o), vec!["A.md", "B.txt"], "实际: {:?}", names(&o));
    }
}
