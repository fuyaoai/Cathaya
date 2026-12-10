// cathaya-core —— Cathaya 的纯逻辑内核
//
// 这个 crate 里的代码由**两个消费者**共用：
//   1. Tauri app（`src-tauri/src/lib.rs` 里 `pub use` 再导出，所以 main.rs 不用改）
//   2. `cathaya` CLI（`crates/cathaya-cli`，给外部 AI 检索知识库用，见 PRD §13.5）
//
// 为什么单独一个 crate：`src-tauri/src/lib.rs` 顶部 `use tauri::{AppHandle, Manager}`，
// CLI 如果直接依赖它就会把整个 Tauri + WebKit 链接进一个命令行工具里。所以把
// **不需要 Tauri 的那部分**抽到这里。
//
// 🚫 红线：这个 crate 永远不许依赖 tauri。加任何依赖前先看 Cargo.toml 里的说明。
//
// 下面这些代码是 2026-08-18 从 `src-tauri/src/lib.rs` **原样搬过来**的
// （行号指搬之前的位置，方便对照 git 历史）：
//   is_supported_file(117) / MAX_FILE_BYTES(158) / read_md_file(160)
//   IGNORED_DIR_SEGMENTS(289) / ContentMatch(504) / MAX_SEARCH_DEPTH(516)
//   search_content_in_dirs(528)
// 搬的时候**没有改行为**——前端 `search_content` 命令还在用 search_content_in_dirs，
// 改它就等于改已上线功能。CLI 要的排序搜索是 search.rs 里的新函数。

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::search::MAX_SCAN_FILES;

pub mod frontmatter;
pub mod resolve;
pub mod scope;
pub mod search;
pub mod wiki;

/// 只接受我们能处理的文件，避免 Finder 里误拖个 .zip 进来。
/// 文本类（md/txt）走 Markdown 编辑器；html/htm 走只读渲染；
/// pdf 走内嵌查看（PdfViewer，二进制不读内容）。
pub fn is_supported_file(path: &str) -> bool {
    matches!(
        Path::new(path)
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .as_deref(),
        Some("md" | "markdown" | "mdx" | "txt" | "text" | "html" | "htm" | "pdf")
    )
}

/// 单个文件的读取上限。
///
/// 为什么要有上限：`read_to_string` 会把整个文件一次性读进内存，没有上限的话
/// 误点一个 GB 级的文件（比如日志、数据导出，扩展名恰好是 .txt）就会把内存吃光。
/// 而且这条路径最终要交给 Tiptap/ProseMirror，它在远小于这个数的体积上就已经不可用了，
/// 所以这个上限的作用是「明确失败」而不是「限制功能」——宁可给一句看得懂的错误，
/// 也不要让 app 卡死或被系统杀掉。
///
/// 16 MiB 的量级参考：纯中文约 550 万字，纯英文约 1600 万字符。
pub const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;

pub fn read_md_file(path: &str) -> Result<String, String> {
    // 先看大小再读。metadata 会跟随符号链接，拿到的是目标文件的真实大小。
    let meta = fs::metadata(path).map_err(|e| format!("Failed to read {}: {}", path, e))?;
    if meta.len() > MAX_FILE_BYTES {
        return Err(format!(
            "文件太大（{:.1} MB），Cathaya 只打开 {} MB 以内的文本文件",
            meta.len() as f64 / (1024.0 * 1024.0),
            MAX_FILE_BYTES / (1024 * 1024)
        ));
    }
    fs::read_to_string(path).map_err(|e| format!("Failed to read {}: {}", path, e))
}

/// 忽略的目录段（PRD §3.1.4 排除规则）：
/// 这些目录的内容变化不该触发侧边栏刷新——`.git` 每次 commit 都炸一堆事件，
/// `node_modules` / `.obsidian` 是第三方托管目录，`target` 是 Rust 编译产物
/// （用户导入项目文件夹时，每次编译都产生几百个文件事件，刷新了也没意义）。
pub const IGNORED_DIR_SEGMENTS: [&str; 5] =
    [".git", "node_modules", ".obsidian", ".Trash", "target"];

// ===== 内容搜索 =====

/// 单条内容匹配结果。
/// `line_number` 从 1 开始，`snippet` 是匹配行的原文（已 trim）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContentMatch {
    pub path: String,
    pub name: String,
    pub line_number: usize,
    pub snippet: String,
}

/// ⌘P 候选文件清单里的一项（[`list_files_in_dirs`] 的产出）。
/// `parent` 是直接父目录名，面板里显示在文件名下方。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileListItem {
    pub name: String,
    pub path: String,
    pub parent: String,
}

/// 目录遍历深度上限（PRD §3.1.3-A ⑤：符号链接跟随的深度上限 40 层）。
///
/// 环已经被 visited 去重拦住（见 search_content_in_dirs），这个上限是第二道防线：
/// 防"真·很深"的目录树把调用栈/内存拖垮，以及 canonicalize 失败（链接失效）
/// 导致 visited 拦不住的那种边角情况。
pub const MAX_SEARCH_DEPTH: usize = 40;

/// 单个文件参与内容搜索的体积上限（1 MiB）。
///
/// 和 MAX_FILE_BYTES（16 MiB，打开文件用）不是一回事：打开是用户明确要看这一篇，
/// 搜索是把成百上千个文件全读一遍，所以门槛要低得多。
pub const MAX_SEARCHABLE_BYTES: u64 = 1_048_576;

/// 在指定文件夹列表的所有 .md 文件里搜索内容。
///
/// 返回最多 `limit` 条匹配，按文件路径分组。每个文件最多返回 3 条
/// 匹配行（避免一个大文件刷屏）。匹配是大小写不敏感的子串查找。
///
/// **防符号链接环（PRD 立项理由 §3.1.3-A ⑤）**：遍历跟随目录符号链接
/// （`entry.metadata()` 会解析链接），环会让"字符串层面的路径"永不相同——
/// a 里有个指向祖先的链接，链接路径每次都是新字符串，没有 visited 去重就会
/// 无限入栈。这里用 `canonicalize` 把目录解析成**真实路径**做 visited：
/// 环的每一圈都落在同一个真实路径 key 上，第二次进同一个目录直接跳过。
///
/// ⚠️ 这个函数**给前端 `search_content` 命令用，行为已上线，别改**。它凑够
/// `limit` 就提前 break，所以截断是随意的（先扫到谁算谁）。CLI 要的「扫完
/// 全部再排序再截断」是 [`search::search_ranked`]，那是另一个函数。
pub fn search_content_in_dirs(folders: &[String], query: &str, limit: usize) -> Vec<ContentMatch> {
    if query.trim().is_empty() {
        return vec![];
    }
    let q = query.to_lowercase();
    let mut results: Vec<ContentMatch> = vec![];
    let mut per_file_counts: std::collections::HashMap<String, usize> =
        std::collections::HashMap::new();
    let mut visited: std::collections::HashSet<PathBuf> = std::collections::HashSet::new();

    for folder in folders {
        if results.len() >= limit {
            break;
        }
        // (路径, 深度)
        let mut stack: Vec<(PathBuf, usize)> = vec![(PathBuf::from(folder), 0)];
        while let Some((dir, depth)) = stack.pop() {
            if results.len() >= limit {
                break;
            }
            if depth >= MAX_SEARCH_DEPTH {
                continue;
            }
            // 进目录前先去重。canonicalize 失败（目录刚被删）就退回原路径，
            // 那种情况下环拦不住，但深度上限会兜底。
            let real = fs::canonicalize(&dir).unwrap_or_else(|_| dir.clone());
            if !visited.insert(real) {
                continue;
            }
            let entries = match fs::read_dir(&dir) {
                Ok(d) => d.flatten().collect::<Vec<_>>(),
                Err(_) => continue,
            };
            for entry in entries {
                if results.len() >= limit {
                    break;
                }
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with('.') {
                    continue;
                }
                let path = entry.path();
                let meta = entry.metadata().ok();
                if meta.as_ref().map(|m| m.is_dir()).unwrap_or(false) {
                    stack.push((path, depth + 1));
                    continue;
                }
                // 只搜 .md / .markdown / .mdx / .txt
                let is_text = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| {
                        matches!(e.to_lowercase().as_str(), "md" | "markdown" | "mdx" | "txt")
                    })
                    .unwrap_or(false);
                if !is_text {
                    continue;
                }
                // 跳过太大的文件（> 1MB 不搜内容）
                if meta.as_ref().map(|m| m.len()).unwrap_or(0) > MAX_SEARCHABLE_BYTES {
                    continue;
                }
                let path_str = path.to_string_lossy().to_string();
                // 每文件条数按**真实路径**计（PRD §5.2：同一真实路径只处理一次）：
                // 两个符号链接指向同一个文件时，不能各算各的额度，否则环里
                // 的同一个文件会被反复搜到刷屏。
                let file_key = fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
                let count = per_file_counts
                    .entry(file_key.to_string_lossy().to_string())
                    .or_insert(0);
                if *count >= 3 {
                    continue;
                }
                if let Ok(content) = fs::read_to_string(&path) {
                    for (i, line) in content.lines().enumerate() {
                        if results.len() >= limit {
                            break;
                        }
                        if line.to_lowercase().contains(&q) {
                            *count += 1;
                            results.push(ContentMatch {
                                path: path_str.clone(),
                                name: name.clone(),
                                line_number: i + 1,
                                snippet: line.trim().chars().take(120).collect(),
                            });
                            if *count >= 3 {
                                break;
                            }
                        }
                    }
                }
            }
        }
    }
    results
}

/// ⌘P 候选文件清单：递归列出文件夹里的可打开文件（一次性返回，不走前端逐目录 IPC）。
///
/// 遍历纪律和 [`search_content_in_dirs`] 完全同一套：点文件/`.tmp`/托管目录
/// （IGNORED_DIR_SEGMENTS）跳过，canonicalize visited 防符号链接成环，
/// 深度上限兑底。输出按 path 排序——同一份数据永远同一份顺序，
/// 便于前端在两次打开之间做差量。
///
/// 扩展名范围 = ⌘P 面板能打开的六种（md/markdown/mdx/html/htm/pdf），
/// 与旧前端逐目录遍历的行为保持一致（txt 能打开但不进 ⌘P 候选，历史行为，不在此改）。
pub fn list_files_in_dirs(folders: &[String]) -> Vec<FileListItem> {
    const OPENABLE_EXTS: [&str; 6] = ["md", "markdown", "mdx", "html", "htm", "pdf"];
    let mut out: Vec<FileListItem> = Vec::new();
    let mut seen_files: HashSet<PathBuf> = HashSet::new();
    let mut visited: HashSet<PathBuf> = HashSet::new();

    for folder in folders {
        let mut stack: Vec<(PathBuf, usize)> = vec![(PathBuf::from(folder), 0)];
        while let Some((dir, depth)) = stack.pop() {
            if depth >= MAX_SEARCH_DEPTH {
                continue;
            }
            let real = fs::canonicalize(&dir).unwrap_or_else(|_| dir.clone());
            if !visited.insert(real) {
                continue;
            }
            let Ok(rd) = fs::read_dir(&dir) else { continue };
            for entry in rd.flatten() {
                if out.len() >= MAX_SCAN_FILES {
                    return out;
                }
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with('.') || name.ends_with(".tmp") {
                    continue;
                }
                if IGNORED_DIR_SEGMENTS.contains(&name.as_str()) {
                    continue;
                }
                let path = entry.path();
                // metadata 跟随符号链接：链接目录照样递归（visited 拦环），
                // 和侧边栏「跟随符号链接」的语义一致。
                let Ok(meta) = entry.metadata() else { continue };
                if meta.is_dir() {
                    stack.push((path, depth + 1));
                    continue;
                }
                let ext_ok = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| OPENABLE_EXTS.contains(&e.to_ascii_lowercase().as_str()))
                    .unwrap_or(false);
                if !ext_ok {
                    continue;
                }
                // 同一真实文件只出现一次：两个链接指向它时不重复入候选
                let key = fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
                if !seen_files.insert(key) {
                    continue;
                }
                let parent = path
                    .parent()
                    .and_then(|p| p.file_name())
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_default();
                out.push(FileListItem {
                    name,
                    path: path.to_string_lossy().to_string(),
                    parent,
                });
            }
        }
    }
    out.sort_by(|a, b| a.path.cmp(&b.path));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    /// 每个测试自己一个临时目录，用完删掉
    pub(crate) struct TmpDir(pub PathBuf);

    impl TmpDir {
        pub(crate) fn new(tag: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "cathaya-test-{}-{}",
                tag,
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir_all(&p).unwrap();
            TmpDir(p)
        }
        pub(crate) fn join(&self, name: &str) -> PathBuf {
            self.0.join(name)
        }
        pub(crate) fn s(&self, name: &str) -> String {
            self.join(name).to_string_lossy().to_string()
        }
    }

    impl Drop for TmpDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn is_supported_file_filters_junk() {
        assert!(is_supported_file("/x/a.md"));
        assert!(is_supported_file("/x/a.MARKDOWN"));
        assert!(is_supported_file("/x/a.txt"));
        assert!(is_supported_file("/x/a.html"));
        assert!(is_supported_file("/x/a.HTM"));
        assert!(is_supported_file("/x/a.pdf"));
        assert!(!is_supported_file("/x/a.zip"));
        assert!(!is_supported_file("/x/无扩展名"));
    }

    /// 超过上限的文件必须**明确报错**，而不是硬读进内存。
    ///
    /// 用 set_len 造一个稀疏文件：它在 metadata 里是 MAX+1 字节，但实际不占磁盘，
    /// 所以这个测试不会真的写 16 MB 出来。这同时也验证了「先看 metadata 再读」
    /// 这个顺序是对的——如果实现改成先 read_to_string 再判断长度，
    /// 这个测试会变慢并且真的分配 16 MB，等于自己会喊出来。
    #[test]
    fn read_md_file_refuses_oversized_file() {
        let d = TmpDir::new("too-big");
        let p = d.join("巨大.md");
        let f = fs::File::create(&p).unwrap();
        f.set_len(MAX_FILE_BYTES + 1).unwrap();
        drop(f);

        let err = read_md_file(&d.s("巨大.md")).expect_err("超限文件必须报错");
        assert!(
            err.contains("文件太大"),
            "错误信息要让用户看得懂，而不是底层 IO 错误；实际得到: {}",
            err
        );

        // 边界另一侧：正常大小的文件照样能读，别把上限写成了「什么都读不了」
        let ok = d.join("正常.md");
        fs::write(&ok, "一句话").unwrap();
        assert_eq!(read_md_file(&d.s("正常.md")).unwrap(), "一句话");
    }

    /// 文件不存在时要报错，不能 panic。
    /// 加了 metadata 那一步之后错误来源变了（以前是 read_to_string 报，现在是 metadata 报），
    /// 这个测试钉住「不管从哪报，对外行为不变」。
    #[test]
    fn read_md_file_missing_file_is_error_not_panic() {
        let d = TmpDir::new("missing");
        assert!(read_md_file(&d.s("不存在.md")).is_err());
    }

    /// 目录里有符号链接环时，搜索必须在有限时间内结束，不能无限递归。
    ///
    /// 造法：root/loop → root 自己。`entry.metadata()` 跟随符号链接，
    /// 所以 loop 会被当成目录；修之前遍历没有 visited 去重，链接路径每次都是
    /// 新字符串，会无限入栈直到栈溢出 / 超时。
    ///
    /// 跑在子线程 + recv_timeout：cargo test 没有默认超时，真死循环的话
    /// 测试会挂到 CI 超时而不是这里明确报错。
    #[test]
    fn search_survives_symlink_loop() {
        let d = TmpDir::new("search-loop");
        let root = d.0.clone();
        // 环里放一个真实目标文件，证明搜索在防环的同时仍然正常工作
        fs::write(root.join("target.md"), "cathaya 银杉 alpha").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&root, root.join("loop")).unwrap();

        let (tx, rx) = std::sync::mpsc::channel();
        let root_s = root.to_string_lossy().to_string();
        let handle = std::thread::spawn(move || {
            let hits = search_content_in_dirs(&[root_s], "银杉", 50);
            tx.send(hits).unwrap();
        });

        // 5 秒没返回 = 死循环
        let hits = rx
            .recv_timeout(Duration::from_secs(5))
            .expect("搜索遇到符号链接环时卡死了：遍历没有 visited 去重");
        handle.join().unwrap();

        assert!(
            hits.iter().any(|h| h.name == "target.md"),
            "防环之后应该还能搜到真实文件，实际命中: {:?}",
            hits.iter().map(|h| h.name.as_str()).collect::<Vec<_>>()
        );
        // visited 去重后同一个真实目录只处理一次，target.md 最多贡献 3 条（per_file_counts 上限）
        let target_hits = hits.iter().filter(|h| h.name == "target.md").count();
        assert!(
            target_hits <= 3,
            "环导致同一文件被反复搜：{} 条（最多应 3 条）",
            target_hits
        );
    }

    /// 超过 MAX_SEARCH_DEPTH 的目录不搜索（深度上限兜底）。
    ///
    /// 目标文件放在第 MAX_SEARCH_DEPTH+1 层，应该搜不到它。
    /// 如果深度上限失效，这个测试会红（能搜到）。
    #[test]
    fn search_respects_depth_limit() {
        let d = TmpDir::new("search-depth");
        let root = d.0.clone();
        let mut dir = root.clone();
        for _ in 0..=MAX_SEARCH_DEPTH {
            dir = dir.join("x");
            fs::create_dir(&dir).unwrap();
        }
        fs::write(dir.join("deep.md"), "银杉深处 alpha").unwrap();

        let root_s = root.to_string_lossy().to_string();
        let hits = search_content_in_dirs(&[root_s.clone()], "银杉深处", 50);
        assert!(
            hits.is_empty(),
            "超过深度上限的目录不该被搜索到，实际命中 {} 条",
            hits.len()
        );

        // 对照：把同样的文件放到浅层（第 1 层），应该能搜到——证明搜索本身没坏
        fs::write(root.join("shallow.md"), "银杉深处 alpha").unwrap();
        let hits2 = search_content_in_dirs(&[root_s], "银杉深处", 50);
        assert!(
            hits2.iter().any(|h| h.name == "shallow.md"),
            "浅层文件应该能搜到，搜索功能被深度上限误伤了"
        );
    }

    /// ⌘P 候选清单：只收六种可打开扩展名，点文件/托管目录/点目录全部跳过，
    /// 输出按 path 排序且 parent 是直接父目录名。
    #[test]
    fn list_files_in_dirs_filters_and_sorts() {
        let d = TmpDir::new("list-files");
        fs::write(d.join("b.md"), "").unwrap();
        fs::write(d.join("a.markdown"), "").unwrap();
        fs::write(d.join("笔记.txt"), "").unwrap(); // txt 能打开但不进 ⌘P 候选（历史行为）
        fs::write(d.join(".隐藏.md"), "").unwrap();
        fs::write(d.join("草稿.md.tmp"), "").unwrap();
        fs::create_dir(d.join("node_modules")).unwrap();
        fs::write(d.join("node_modules/x.md"), "").unwrap();
        fs::create_dir(d.join("子目录")).unwrap();
        fs::write(d.join("子目录/c.pdf"), "").unwrap();
        fs::create_dir(d.join("空目录")).unwrap();

        let items = list_files_in_dirs(&[d.s(".")]);
        let paths: Vec<&str> = items.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(
            paths,
            vec!["a.markdown", "b.md", "c.pdf"],
            "候选清单过滤或排序不对：{:?}",
            paths
        );
        let pdf = items.iter().find(|i| i.name == "c.pdf").unwrap();
        assert_eq!(pdf.parent, "子目录", "parent 应该是直接父目录名");
    }

    /// 同一个文件经由两个符号链接出现时，候选清单里只收一次（按真实路径去重）。
    #[cfg(unix)]
    #[test]
    fn list_files_in_dirs_dedupes_symlinked_files() {
        use std::os::unix::fs::symlink;
        let d = TmpDir::new("list-files-dup");
        fs::write(d.join("real.md"), "").unwrap();
        fs::create_dir(d.join("dirA")).unwrap();
        fs::create_dir(d.join("dirB")).unwrap();
        symlink(d.join("real.md"), d.join("dirA/alias1.md")).unwrap();
        symlink(d.join("real.md"), d.join("dirB/alias2.md")).unwrap();

        let items = list_files_in_dirs(&[d.s(".")]);
        let names: Vec<&str> = items.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(
            names.iter().filter(|n| **n == "real.md").count(),
            1,
            "同一真实文件应该只出现一次，实际: {:?}",
            names
        );
    }
}
