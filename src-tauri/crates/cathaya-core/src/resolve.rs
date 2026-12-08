//! resolve.rs —— 把「一个笔记的说法」变成「一个确定的文件路径」
//!
//! `show` / `path` / `open` 三条命令都要先做这件事。AI 手里可能只有一个标题、
//! 一个文件名、或者一段路径，得都能认。
//!
//! 为什么要分四步而不是直接模糊匹配：AI 会把上一条 `search` 输出里的 `path`
//! 直接喂回来（最常见的用法），这条路径必须**零歧义、零开销**地命中。所以
//! 精确匹配排在最前面，模糊匹配只是兜底。

use std::path::{Path, PathBuf};

use crate::frontmatter::{extract_h1, has_private_flag};
use crate::scope::Scope;
use crate::search::list_candidates;

/// 定位结果。
pub enum Resolved {
    /// 找到了唯一一篇（或选定了字典序第一篇）。
    /// `others` 是同样匹配但没被选中的，调用方应该打到 stderr 提示歧义。
    Found { path: PathBuf, others: Vec<PathBuf> },
    /// 范围里没有这篇
    NotFound,
    /// 找到了但被隐私闸门拦住。**刻意和 NotFound 用同一个退出码**，
    /// 但消息不同（见 CLI）——用户自己在终端里查得知道是被拦了，
    /// 而不是以为文件丢了。
    Private(PathBuf),
}

/// 在范围内定位一篇笔记。
///
/// 按顺序尝试，第一步有结果就不再往下走：
/// 1. 直接就是个存在的文件路径（绝对，或相对 `cwd`）
/// 2. 文件名精确匹配（扩展名可省略）
/// 3. H1 标题精确匹配（大小写不敏感、去首尾空格）
/// 4. 文件名子串匹配
pub fn resolve_note(scope: &Scope, needle: &str, cwd: &Path) -> Resolved {
    let needle = needle.trim();
    if needle.is_empty() {
        return Resolved::NotFound;
    }

    // ===== 第 1 步：当成路径 =====
    for cand in [PathBuf::from(needle), cwd.join(needle)] {
        if cand.is_file() {
            return gate(cand);
        }
    }

    let (candidates, _capped) = list_candidates(scope);
    let needle_lc = needle.to_lowercase();

    // ===== 第 2 步：文件名精确（含/不含扩展名都算） =====
    let exact: Vec<PathBuf> = candidates
        .iter()
        .filter(|(p, _)| {
            let name = file_name_lc(p);
            let stem = file_stem_lc(p);
            name == needle_lc || stem == needle_lc
        })
        .map(|(p, _)| p.clone())
        .collect();
    if let Some(r) = pick(exact) {
        return r;
    }

    // ===== 第 3 步：H1 标题精确 =====
    // 这一步要读文件内容，所以放在文件名匹配之后——大多数情况前面就命中了，
    // 不用为了一次定位把几百个文件读一遍。
    let by_title: Vec<PathBuf> = candidates
        .iter()
        .filter(|(p, _)| {
            std::fs::read_to_string(p)
                .ok()
                .and_then(|c| extract_h1(&c))
                .map(|t| t.trim().to_lowercase() == needle_lc)
                .unwrap_or(false)
        })
        .map(|(p, _)| p.clone())
        .collect();
    if let Some(r) = pick(by_title) {
        return r;
    }

    // ===== 第 4 步：文件名子串 =====
    let fuzzy: Vec<PathBuf> = candidates
        .iter()
        .filter(|(p, _)| file_name_lc(p).contains(&needle_lc))
        .map(|(p, _)| p.clone())
        .collect();
    if let Some(r) = pick(fuzzy) {
        return r;
    }

    Resolved::NotFound
}

/// 从一批同样匹配的候选里挑一个。
///
/// 挑**路径升序第一个**而不是「最近修改」之类的启发式：定位结果必须可预测，
/// AI 才能信任 `cathaya show <标题>` 这种用法。歧义信息由调用方报到 stderr。
fn pick(mut matches: Vec<PathBuf>) -> Option<Resolved> {
    if matches.is_empty() {
        return None;
    }
    matches.sort();
    let chosen = matches.remove(0);
    Some(match gate(chosen) {
        Resolved::Found { path, .. } => Resolved::Found {
            path,
            others: matches,
        },
        other => other,
    })
}

/// 隐私闸门。和搜索一样**现读文件**，不查任何缓存。
fn gate(path: PathBuf) -> Resolved {
    match std::fs::read_to_string(&path) {
        Ok(content) if has_private_flag(&content) => Resolved::Private(path),
        Ok(_) => Resolved::Found {
            path,
            others: vec![],
        },
        // 读不出来（二进制 pdf、权限不足）：不当成隐私，但也没法确认它不是。
        // 只有文本文件才可能带 frontmatter，所以这里放行给上层去报 IO 错误。
        Err(_) => Resolved::Found {
            path,
            others: vec![],
        },
    }
}

fn file_name_lc(p: &Path) -> String {
    p.file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

fn file_stem_lc(p: &Path) -> String {
    p.file_stem()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Fx(PathBuf);

    impl Fx {
        fn new(tag: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "cathaya-resolve-{}-{}",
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

    fn found(r: Resolved) -> PathBuf {
        match r {
            Resolved::Found { path, .. } => path,
            Resolved::NotFound => panic!("应该找到，实际 NotFound"),
            Resolved::Private(_) => panic!("应该找到，实际被隐私拦住"),
        }
    }

    /// 第 1 步：AI 最常见的用法是把 search 输出的 path 原样喂回来。
    #[test]
    fn resolves_absolute_path() {
        let f = Fx::new("abs");
        let p = f.write("笔记.md", "# 甲\n");
        assert_eq!(found(resolve_note(&f.scope(), &p.to_string_lossy(), &f.0)), p);
    }

    #[test]
    fn resolves_relative_path_against_cwd() {
        let f = Fx::new("rel");
        let p = f.write("子/笔记.md", "# 甲\n");
        let got = found(resolve_note(&f.scope(), "子/笔记.md", &f.0));
        assert_eq!(got, p);
    }

    /// 第 2 步：文件名，扩展名可省略。
    #[test]
    fn resolves_by_filename_with_and_without_extension() {
        let f = Fx::new("fname");
        let p = f.write("定价策略.md", "# 甲\n");
        // 用一个和 cwd 无关的目录当 cwd，确保不是第 1 步命中的
        let elsewhere = std::env::temp_dir();
        assert_eq!(found(resolve_note(&f.scope(), "定价策略.md", &elsewhere)), p);
        assert_eq!(found(resolve_note(&f.scope(), "定价策略", &elsewhere)), p);
        // 大小写不敏感
        let q = f.write("Pricing.md", "# 乙\n");
        assert_eq!(found(resolve_note(&f.scope(), "pricing", &elsewhere)), q);
    }

    /// 第 3 步：H1 标题。文件名和标题不一样时也能找到。
    #[test]
    fn resolves_by_h1_title() {
        let f = Fx::new("title");
        let p = f.write("2026-08-18-随手记.md", "# 定价策略终稿\n正文\n");
        let got = found(resolve_note(&f.scope(), "定价策略终稿", &std::env::temp_dir()));
        assert_eq!(got, p);
    }

    /// 第 4 步：文件名子串兜底。
    #[test]
    fn resolves_by_filename_substring() {
        let f = Fx::new("fuzzy");
        let p = f.write("2026 年度定价策略复盘.md", "# 甲\n");
        let got = found(resolve_note(&f.scope(), "年度定价", &std::env::temp_dir()));
        assert_eq!(got, p);
    }

    /// 精确匹配必须优先于子串匹配——否则 `show 定价` 可能给你
    /// 「关于定价的一百个想法.md」而不是「定价.md」。
    #[test]
    fn exact_beats_substring() {
        let f = Fx::new("prio");
        let exact = f.write("定价.md", "# 甲\n");
        f.write("关于定价的一百个想法.md", "# 乙\n");
        let got = found(resolve_note(&f.scope(), "定价", &std::env::temp_dir()));
        assert_eq!(got, exact);
    }

    /// 歧义时取路径升序第一个，其余原样带出来让 CLI 报到 stderr。
    #[test]
    fn ambiguity_picks_first_and_reports_others() {
        let f = Fx::new("ambig");
        f.write("a/笔记.md", "# 甲\n");
        f.write("b/笔记.md", "# 乙\n");
        match resolve_note(&f.scope(), "笔记", &std::env::temp_dir()) {
            Resolved::Found { path, others } => {
                assert!(path.to_string_lossy().contains("/a/"), "该取升序第一个");
                assert_eq!(others.len(), 1, "另一篇要带出来提示歧义");
            }
            _ => panic!("应该找到"),
        }
    }

    #[test]
    fn not_found_is_not_found() {
        let f = Fx::new("404");
        f.write("甲.md", "# 甲\n");
        assert!(matches!(
            resolve_note(&f.scope(), "根本没有这篇", &std::env::temp_dir()),
            Resolved::NotFound
        ));
        assert!(matches!(
            resolve_note(&f.scope(), "", &std::env::temp_dir()),
            Resolved::NotFound
        ));
    }

    /// 隐私文件在这一层就被拦住，四条路径都拦。
    #[test]
    fn private_note_is_gated_on_every_path() {
        let f = Fx::new("private");
        let p = f.write("机密定价.md", "---\nprivate: true\n---\n# 内部定价\n");
        let elsewhere = std::env::temp_dir();
        // 第 1 步：直接给路径
        assert!(matches!(
            resolve_note(&f.scope(), &p.to_string_lossy(), &f.0),
            Resolved::Private(_)
        ));
        // 第 2 步：文件名
        assert!(matches!(
            resolve_note(&f.scope(), "机密定价", &elsewhere),
            Resolved::Private(_)
        ));
        // 第 3 步：标题
        assert!(matches!(
            resolve_note(&f.scope(), "内部定价", &elsewhere),
            Resolved::Private(_)
        ));
        // 第 4 步：子串
        assert!(matches!(
            resolve_note(&f.scope(), "机密", &elsewhere),
            Resolved::Private(_)
        ));

        // 反向确认：去掉标记就能拿到
        f.write("机密定价.md", "# 内部定价\n");
        assert_eq!(found(resolve_note(&f.scope(), "机密定价", &elsewhere)), p);
    }
}
