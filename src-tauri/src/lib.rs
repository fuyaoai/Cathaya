// Cathaya Tauri 2 后端（P2 · 文件系统 + 持久化）
//
// P2 新增 commands：
//   - list_dir(path)              → 读文件夹内容（含 .md / 子文件夹）
//   - create_dir(path)            → 创建文件夹
//   - create_file(path)           → 创建空文件（不覆盖）
//   - trash_path(path)            → 挪进系统废纸篓（默认删除语义，可撤销）
//   - delete_path(path)           → 永久删除文件 / 空文件夹（需前端二次确认）
//   - copy_file(path)             → 创建副本，返回新路径
//   - rename_path(from, to)       → 移动/重命名（拒绝覆盖已有目标）
//   - reveal_in_finder(path)      → 在访达/Finder 显示
//   - load_state(key)             → 读持久化 JSON
//   - save_state(key, value)      → 写持久化 JSON
//   - show_in_finder(path)        → 同 reveal_in_finder，命令名更清楚
//   - 文件夹树数据结构
//
// 架构决策：所有 #[tauri::command] 都放 main.rs（Rust 1.96 + Tauri 2.11 限制）
// lib.rs 放数据结构 + 工具函数

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use notify::event::ModifyKind;
use notify::{EventKind, RecursiveMode, Watcher};

/// 调试日志：只在 debug 构建输出（与 main.rs 的同名宏保持一致）。
macro_rules! dprintln {
    ($($arg:tt)*) => {
        #[cfg(debug_assertions)]
        { eprintln!($($arg)*); }
    };
}
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

// ===== 数据结构 =====

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct FilePayload {
    pub path: String,
    pub content: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct FileChangeEvent {
    pub path: String,
    pub kind: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: Option<i64>, // unix timestamp seconds
    pub extension: Option<String>,
    /// 是否符号链接（PRD §3.1.3-A ⑤）
    pub is_symlink: bool,
    /// 链接目标（canonicalize 后的真实路径；断链为 None）
    pub link_target: Option<String>,
    /// 链接是否断链（目标不存在）
    pub link_broken: bool,
    /// 是否 Finder 替身文件（.alias 扩展名或 Apple alias 内容签名）。
    /// 替身是**普通文件**不是符号链接，目前只识别不解析。
    pub is_alias: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct DirListing {
    pub path: String,
    pub entries: Vec<DirEntry>,
    pub error: Option<String>,
}

pub struct WatcherStateInner {
    pub current: Mutex<Option<(PathBuf, notify::RecommendedWatcher)>>,
}

impl Default for WatcherStateInner {
    fn default() -> Self {
        Self {
            current: Mutex::new(None),
        }
    }
}

pub type WatcherState = WatcherStateInner;

/// 已导入文件夹的递归监听器（一个 watcher watch 多个顶层目录）。
#[derive(Default)]
pub struct DirWatcherStateInner {
    pub watcher: Mutex<Option<notify::RecommendedWatcher>>,
}

pub type DirWatcherState = DirWatcherStateInner;

// 「等着被打开的文件」队列。
//
// 为什么需要队列：macOS 双击 .md 时，系统把文件给到 app 的时机可能**早于**
// webview 加载完 JS。这时候直接 emit 事件，前端还没挂监听，事件就丢了，
// 表现是「双击了却只弹出空白窗口」。所以后端先把路径攒在这里，前端启动后
// 主动 take 一次；之后再来的文件走 emit 事件通知前端来 take。
#[derive(Default)]
pub struct PendingFilesInner {
    pub paths: Mutex<Vec<String>>,
}

pub type PendingFiles = PendingFilesInner;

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

/// 把路径塞进待打开队列，返回是否真的加了新东西（用来决定要不要 emit）
pub fn queue_pending_files(state: &PendingFiles, incoming: Vec<String>) -> bool {
    let mut guard = state.paths.lock().unwrap();
    let mut added = false;
    for p in incoming {
        if !is_supported_file(&p) {
            continue;
        }
        if !Path::new(&p).is_file() {
            continue;
        }
        if !guard.contains(&p) {
            guard.push(p);
            added = true;
        }
    }
    added
}

// ===== 工具函数（不带宏） =====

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

pub fn write_md_file(path: &str, content: &str) -> Result<(), String> {
    let p = Path::new(path);
    let tmp_path = p.with_extension("md.tmp");

    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create parent dir: {}", e))?;
    }

    write_atomic(&tmp_path, p, content.as_bytes())
        .map_err(|e| format!("Failed to write {}: {}", path, e))
}

/// 真正原子的「写 tmp → 落盘 → rename → 目录项落盘」。
///
/// 为什么不能只 `fs::write` + `fs::rename`：
/// `fs::write` 返回 Ok 只代表数据交给了内核缓存，**不代表落盘**。断电/内核崩溃时
/// 可能出现「rename 已经生效，但内容还是空的」——结果是一个长度为 0 的 .md，
/// 而旧内容已经被 rename 覆盖没了。写 tmp + rename 这套动作的全部意义就是
/// 「要么旧的要么新的，绝不出现半截的」，少了 fsync 这个保证根本不成立。
///
/// 两次 fsync 各管一件事，缺一不可：
///   - `f.sync_all()`  ：保证 tmp 文件的**内容**落盘
///   - 父目录 `sync_all()`：保证 rename 这个**目录项变更**落盘
/// 只做前者的话，可能内容在盘上但"新名字"还没有，重启后文件又变回旧的。
///
/// 代价实测（见 tests/fsync_cost.rs，2026-08-08，62 KB 内容，本机 SSD）：
///   无 fsync 0.305 ms → 加文件 fsync 5.405 ms → 再加目录 fsync 8.126 ms
/// 净增约 7.8 ms。5 ms 这个量级说明 macOS 上 `sync_all` 做的是真正的刷盘屏障
/// （普通 fsync 只会是 0.1 ms 级）。
///
/// 为什么这个代价可以接受：调用方 `write_file` 是 `#[tauri::command(async)]`，
/// 跑在阻塞线程池上而不是 UI 线程，8 ms 用户感觉不到。
/// **反过来说：如果以后有人把那个 (async) 去掉，这 8 ms 就会变成每次保存卡一下界面。**
fn write_atomic(tmp: &Path, target: &Path, bytes: &[u8]) -> std::io::Result<()> {
    {
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    fs::rename(tmp, target)?;
    // 父目录 fsync 拿不到就算了：不是所有文件系统都支持对目录 fsync，
    // 内容本身已经落盘了，为此让整个保存失败不划算。
    if let Some(parent) = target.parent() {
        if let Ok(d) = fs::File::open(parent) {
            let _ = d.sync_all();
        }
    }
    Ok(())
}

pub fn create_watcher<F>(
    path: PathBuf,
    on_change: F,
) -> Result<notify::RecommendedWatcher, String>
where
    F: Fn(FileChangeEvent) + Send + 'static,
{
    let path_clone = path.clone();
    // FSEvents 报回来的路径是**规范化过**的：监听 /var/... 会收到 /private/var/...
    // （/var 是指向 /private/var 的符号链接）。只跟原始路径比是相等不了的，
    // 结果所有事件被静默丢掉 → 外部修改永远检测不到，而且不报错，纯静默失效。
    // 用户导入一个含符号链接的文件夹就会踩到（PRD §3.1.3-A ⑤）。
    // 所以两个拼法都认。canonicalize 可能失败（文件已被删），失败就退回原路径。
    let canonical = fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(event) = res {
            let kind_str = match event.kind {
                EventKind::Modify(_) => "modified",
                EventKind::Create(_) => "created",
                EventKind::Remove(_) => "deleted",
                _ => return,
            };

            for p in &event.paths {
                if p.extension().and_then(|s| s.to_str()) == Some("tmp") {
                    return;
                }
                if p == &path_clone || p == &canonical {
                    on_change(FileChangeEvent {
                        // 往上报**前端认识的那个拼法**，不是规范化后的。
                        // 前端拿它和 currentFile.path 比，报规范化路径会对不上。
                        path: path_clone.to_string_lossy().to_string(),
                        kind: kind_str.to_string(),
                    });
                }
            }
        }
    })
    .map_err(|e| format!("Failed to create watcher: {}", e))?;

    watcher
        .watch(&path, RecursiveMode::NonRecursive)
        .map_err(|e| format!("Failed to watch {}: {}", path.display(), e))?;

    std::thread::sleep(Duration::from_millis(50));
    Ok(watcher)
}

// ===== 目录监听（PRD §5.2：Finder 改动 → 侧边栏自动刷新） =====

/// 目录变化事件：`path` 是变化的文件/目录路径，`kind` 是 create/remove/rename。
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct DirChangedEvent {
    pub path: String,
    pub kind: String,
}

/// 忽略的目录段（PRD §3.1.4 排除规则）：
/// 这些目录的内容变化不该触发侧边栏刷新——`.git` 每次 commit 都炸一堆事件，
/// `node_modules` / `.obsidian` 是第三方托管目录，`target` 是 Rust 编译产物
/// （用户导入项目文件夹时，每次编译都产生几百个文件事件，刷新了也没意义）。
pub const IGNORED_DIR_SEGMENTS: [&str; 5] = [".git", "node_modules", ".obsidian", ".Trash", "target"];

/// 事件要不要跳过：.tmp 临时文件 + 命中排除段的路径。
pub fn should_skip_dir_event(path: &Path) -> bool {
    if path.extension().and_then(|e| e.to_str()) == Some("tmp") {
        return true;
    }
    for comp in path.components() {
        if let std::path::Component::Normal(name) = comp {
            let s = name.to_string_lossy();
            if IGNORED_DIR_SEGMENTS.contains(&s.as_ref()) {
                return true;
            }
        }
    }
    false
}

/// 递归监听一组顶层文件夹，任何相关事件回调 `on_change`。
///
/// 和 create_watcher（单文件监听）的分工：
///   - create_watcher 盯**一个文件**，给外部修改检测用（NonRecursive）
///   - create_dir_watcher 盯**一组文件夹**（递归），给侧边栏/搜索刷新用
///
/// 过滤规则：
///   - 只报 Create / Remove / Modify(Name)（rename）——文件**内容**改了不报
///     （树只显示名字，内容变化不影响列表；避免 git 频繁写盘刷屏）
///   - 排除 .tmp 和 IGNORED_DIR_SEGMENTS
pub fn create_dir_watcher<F>(
    paths: &[String],
    on_change: F,
) -> Result<notify::RecommendedWatcher, String>
where
    F: Fn(DirChangedEvent) + Send + 'static,
{
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(event) = res else { return };
        let relevant = matches!(
            event.kind,
            EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_))
        );
        if !relevant {
            return;
        }
        for p in &event.paths {
            if should_skip_dir_event(p) {
                continue;
            }
            dprintln!("[DIRWATCH] event {:?} -> {}", event.kind, p.display());
            on_change(DirChangedEvent {
                path: p.to_string_lossy().to_string(),
                kind: "dir-changed".to_string(),
            });
        }
    })
    .map_err(|e| format!("Failed to create dir watcher: {}", e))?;

    for p in paths {
        // 单个路径 watch 失败（不存在/权限）就跳过，不拖垮整个监听
        let _ = watcher.watch(Path::new(p), RecursiveMode::Recursive);
    }

    std::thread::sleep(Duration::from_millis(50));
    Ok(watcher)
}

/// Finder 替身文件检测（PRD §3.1.3-A ⑤）。
///
/// 替身是**普通文件**（Apple 私有格式），不是符号链接，所以 symlink 检测
/// 抓不到它。三种识别方式（按常见程度）：
///   1. 扩展名 `.alias`（Finder 制作替身最常见的命名）
///   2. 内容签名 `book`：新版（macOS 10.13+）Finder 替身是 CFURL bookmark
///      格式，文件以 ASCII "book" 开头（实测 hexdump 确认）
///   3. 内容签名：经典 Carbon alias 文件头 4 字节全 0 + 偏移 8 处 'alis'
///      （0x616C6973）
///
/// 当前只识别**不解析**——解析替身拿到目标路径需要 CoreFoundation 的
/// bookmark API，属于后续工作。识别出来是为了让替身在树里**可见**（带标记），
/// 不至于被扩展名过滤静默吞掉、用户以为丢了。
pub fn looks_like_alias(path: &Path) -> bool {
    if path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("alias"))
        .unwrap_or(false)
    {
        return true;
    }
    // 内容签名：只读 16 字节，很便宜
    if let Ok(mut f) = fs::File::open(path) {
        let mut buf = [0u8; 16];
        if f.read_exact(&mut buf).is_ok() {
            // 新版 bookmark 替身：ASCII "book" 开头
            if &buf[0..4] == b"book" {
                return true;
            }
            // 经典 Carbon alias：前 4 字节全 0 + 偏移 8 处 'alis'
            if &buf[0..4] == [0, 0, 0, 0] && &buf[8..12] == b"alis" {
                return true;
            }
        }
    }
    false
}

pub fn list_dir_inner(path: &str) -> DirListing {
    let p = Path::new(path);
    let mut entries = Vec::new();

    let read_dir_result = fs::read_dir(p);
    match read_dir_result {
        Ok(dir) => {
            for entry in dir.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                // 跳过隐藏文件
                if name.starts_with('.') {
                    continue;
                }
                let entry_path = entry.path();
                let entry_path_str = entry_path.to_string_lossy().to_string();

                // 符号链接识别（PRD §3.1.3-A ⑤）：
                //   symlink_metadata 不跟随链接（拿到链接本身），metadata 跟随
                //   （拿到目标）。先判断是不是链接，是链接再看目标状态。
                let sym_meta = fs::symlink_metadata(&entry_path).ok();
                let is_symlink = sym_meta
                    .as_ref()
                    .map(|m| m.file_type().is_symlink())
                    .unwrap_or(false);

                let (is_dir, size, modified) = if is_symlink {
                    // 链接：跟随目标。目标存在 → 按目标判断目录/大小；
                    // 目标不存在（断链）→ 当"文件"处理（不可展开）。
                    // 注意必须用 fs::metadata（DirEntry::metadata 不跟随链接）。
                    let target_meta = fs::metadata(&entry_path).ok();
                    let m = target_meta.as_ref();
                    (
                        m.map(|x| x.is_dir()).unwrap_or(false),
                        m.map(|x| x.len()).unwrap_or(0),
                        m.and_then(|x| x.modified().ok())
                            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                            .map(|d| d.as_secs() as i64),
                    )
                } else {
                    let m = sym_meta.as_ref();
                    (
                        m.map(|x| x.is_dir()).unwrap_or(false),
                        m.map(|x| x.len()).unwrap_or(0),
                        m.and_then(|x| x.modified().ok())
                            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                            .map(|d| d.as_secs() as i64),
                    )
                };

                // 链接目标用 canonicalize（真实路径）——前端靠它做环检测
                // 和"同一真实路径只展开一次"（PRD §3.1.3-A ⑤）。
                let (link_target, link_broken) = if is_symlink {
                    match fs::canonicalize(&entry_path) {
                        Ok(real) => (Some(real.to_string_lossy().to_string()), false),
                        Err(_) => (None, true), // 断链
                    }
                } else {
                    (None, false)
                };

                let extension = if !is_dir {
                    entry_path
                        .extension()
                        .and_then(|s| s.to_str())
                        .map(|s| s.to_lowercase())
                } else {
                    None
                };

                // Finder 替身检测（只对普通文件；符号链接不是替身）
                let is_alias = !is_dir && !is_symlink && looks_like_alias(&entry_path);

                entries.push(DirEntry {
                    name,
                    path: entry_path_str,
                    is_dir,
                    size,
                    modified,
                    extension,
                    is_symlink,
                    link_target,
                    link_broken,
                    is_alias,
                });
            }
            // 排序：文件夹在前，文件在后，各自按名称
            entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
                (true, false) => std::cmp::Ordering::Less,
                (false, true) => std::cmp::Ordering::Greater,
                _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
            });
            DirListing {
                path: path.to_string(),
                entries,
                error: None,
            }
        }
        Err(e) => DirListing {
            path: path.to_string(),
            entries: vec![],
            error: Some(format!("Failed to read dir: {}", e)),
        },
    }
}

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

/// 目录遍历深度上限（PRD §3.1.3-A ⑤：符号链接跟随的深度上限 40 层）。
///
/// 环已经被 visited 去重拦住（见 search_content_in_dirs），这个上限是第二道防线：
/// 防"真·很深"的目录树把调用栈/内存拖垮，以及 canonicalize 失败（链接失效）
/// 导致 visited 拦不住的那种边角情况。
const MAX_SEARCH_DEPTH: usize = 40;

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
pub fn search_content_in_dirs(
    folders: &[String],
    query: &str,
    limit: usize,
) -> Vec<ContentMatch> {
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
                    .map(|e| matches!(e.to_lowercase().as_str(), "md" | "markdown" | "mdx" | "txt"))
                    .unwrap_or(false);
                if !is_text {
                    continue;
                }
                // 跳过太大的文件（> 1MB 不搜内容）
                if meta.as_ref().map(|m| m.len()).unwrap_or(0) > 1_048_576 {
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

pub fn delete_path_inner(path: &str) -> Result<(), String> {
    let p = Path::new(path);
    let metadata = fs::metadata(p).map_err(|e| format!("Failed to stat: {}", e))?;
    if metadata.is_dir() {
        // 只删空文件夹，递归删除留给前端确认流程
        fs::remove_dir(p).map_err(|e| format!("Failed to remove dir: {}", e))?;
    } else {
        fs::remove_file(p).map_err(|e| format!("Failed to remove file: {}", e))?;
    }
    Ok(())
}

/// 挪进系统废纸篓（PRD D1 的默认删除语义）。
///
/// 为什么不用 fs::remove_file：那是不可逆的。挪进废纸篓后用户能在访达里
/// 「放回原处」，所以前端**不需要**弹二次确认——弹了反而是噪音。
/// 只有 `delete_path_inner`（永久删除）才配确认框。
pub fn trash_path_inner(path: &str) -> Result<(), String> {
    // 先确认存在，否则 trash 的报错很难懂
    if !Path::new(path).exists() {
        return Err(format!("路径不存在：{}", path));
    }
    trash::delete(path).map_err(|e| format!("移到废纸篓失败：{}", e))
}

/// 找一个还没被占用的名字：`笔记.md` → `笔记 副本.md` → `笔记 副本 2.md` → …
///
/// 抄的是访达的行为。注意用 file_stem/extension 拆开，不能直接在整个文件名
/// 后面接后缀，否则会得到 `笔记.md 副本` 这种扩展名丢失的结果。
pub fn unique_copy_path(src: &Path) -> Result<PathBuf, String> {
    let parent = src
        .parent()
        .ok_or_else(|| "路径没有父目录".to_string())?;
    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "文件名无法解析".to_string())?;
    let ext = src.extension().and_then(|s| s.to_str());

    for n in 1..=9999 {
        let base = if n == 1 {
            format!("{} 副本", stem)
        } else {
            format!("{} 副本 {}", stem, n)
        };
        let candidate = match ext {
            Some(e) => parent.join(format!("{}.{}", base, e)),
            None => parent.join(base),
        };
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err("副本太多了，找不到可用的名字".to_string())
}

/// 创建副本，返回新路径。目前只支持文件，文件夹副本留到以后。
pub fn copy_file_inner(path: &str) -> Result<String, String> {
    let src = Path::new(path);
    if src.is_dir() {
        return Err("暂不支持给文件夹创建副本".to_string());
    }
    if !src.is_file() {
        return Err(format!("文件不存在：{}", path));
    }
    let dst = unique_copy_path(src)?;
    fs::copy(src, &dst).map_err(|e| format!("创建副本失败：{}", e))?;
    Ok(dst.to_string_lossy().to_string())
}

pub fn create_dir_inner(path: &str) -> Result<(), String> {
    fs::create_dir_all(path).map_err(|e| format!("Failed to create dir: {}", e))
}

/// 创建空文件。已存在则报错，不覆盖。
pub fn create_file_inner(path: &str) -> Result<(), String> {
    let p = Path::new(path);
    if p.exists() {
        return Err(format!("已存在同名文件：{}", p.display()));
    }
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建父目录失败：{}", e))?;
    }
    fs::write(p, "").map_err(|e| format!("创建文件失败：{}", e))
}

/// 移动 / 重命名。
///
/// `fs::rename` 会**静默覆盖**已存在的目标，那对用户是丢数据。所以这里先挡住。
/// 唯一例外是「只改了大小写」（macOS 默认文件系统不区分大小写，`a.md` → `A.md`
/// 时 to 看起来"已存在"，其实就是它自己），那种情况要放行。
pub fn rename_path_inner(from: &str, to: &str) -> Result<(), String> {
    let from_p = Path::new(from);
    let to_p = Path::new(to);

    if !from_p.exists() {
        return Err(format!("源路径不存在：{}", from));
    }

    if to_p.exists() {
        let same_file = fs::canonicalize(from_p)
            .ok()
            .zip(fs::canonicalize(to_p).ok())
            .map(|(a, b)| a == b)
            .unwrap_or(false);
        if !same_file {
            return Err(format!(
                "目标已存在：{}",
                to_p.file_name().unwrap_or_default().to_string_lossy()
            ));
        }
    }

    fs::rename(from_p, to_p).map_err(|e| format!("重命名失败：{}", e))
}

pub fn reveal_in_finder_inner(path: &str) -> Result<(), String> {
    // macOS: open -R <path> 在访达里显示
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(path)
            .spawn()
            .map_err(|e| format!("Failed to reveal in Finder: {}", e))?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("Reveal in Finder is only supported on macOS".to_string())
    }
}

/// 打开系统废纸篓。
///
/// 为什么单独一个命令而不复用 reveal_in_finder：那个用的是 `open -R`，
/// 对目录来说是「在父目录里选中它」，用户看到的是主文件夹里高亮的废纸篓图标，
/// 还得再双击一次。这里直接 `open` 目录本身，一步到位看到里面的东西。
pub fn open_trash_inner() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var("HOME").map_err(|_| "读不到 HOME".to_string())?;
        std::process::Command::new("open")
            .arg(format!("{}/.Trash", home))
            .spawn()
            .map_err(|e| format!("打开废纸篓失败：{}", e))?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("目前只支持 macOS".to_string())
    }
}

pub fn state_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data dir: {}", e))?;
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create app data dir: {}", e))?;
    Ok(dir)
}

pub fn state_file(app: &AppHandle, key: &str) -> Result<PathBuf, String> {
    let dir = state_dir(app)?;
    // 防止路径穿越
    let safe_key = key
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect::<String>();
    Ok(dir.join(format!("{}.json", safe_key)))
}

pub fn load_state_inner(app: &AppHandle, key: &str) -> Result<serde_json::Value, String> {
    let path = state_file(app, key)?;
    if !path.exists() {
        return Ok(serde_json::Value::Null);
    }
    let content =
        fs::read_to_string(&path).map_err(|e| format!("Failed to read state: {}", e))?;
    serde_json::from_str(&content).map_err(|e| format!("Failed to parse state: {}", e))
}

pub fn save_state_inner(
    app: &AppHandle,
    key: &str,
    value: serde_json::Value,
) -> Result<(), String> {
    let path = state_file(app, key)?;
    let content = serde_json::to_string_pretty(&value)
        .map_err(|e| format!("Failed to serialize state: {}", e))?;
    // 原子写 + fsync。这里比用户文档更需要 fsync：
    // load_state 遇到坏 JSON 会返回 Err，前端 catch 之后静默退回默认值——
    // 也就是说 folders.json 一旦写坏，你导入的文件夹列表会**无声无息地全部消失**。
    let tmp = path.with_extension("json.tmp");
    write_atomic(&tmp, &path, content.as_bytes())
        .map_err(|e| format!("Failed to write state {}: {}", path.display(), e))?;
    Ok(())
}

// ===== 测试 =====
//
// 这些测试只覆盖不需要 AppHandle 的纯文件系统逻辑。
// 重点是「危险行为有没有被挡住」：重命名会不会静默覆盖、副本会不会丢扩展名、
// 废纸篓是不是真的把文件挪走了。

#[cfg(test)]
mod tests {
    use super::*;

    /// 每个测试自己一个临时目录，用完删掉
    struct TmpDir(PathBuf);

    impl TmpDir {
        fn new(tag: &str) -> Self {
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
        fn join(&self, name: &str) -> PathBuf {
            self.0.join(name)
        }
        fn s(&self, name: &str) -> String {
            self.join(name).to_string_lossy().to_string()
        }
    }

    impl Drop for TmpDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn create_file_refuses_to_overwrite() {
        let d = TmpDir::new("create");
        let p = d.s("笔记.md");
        create_file_inner(&p).unwrap();
        assert!(Path::new(&p).is_file());
        // 第二次必须失败，不能把已有内容清空
        fs::write(&p, "重要内容").unwrap();
        assert!(create_file_inner(&p).is_err());
        assert_eq!(fs::read_to_string(&p).unwrap(), "重要内容");
    }

    #[test]
    fn copy_keeps_extension_and_increments() {
        let d = TmpDir::new("copy");
        let src = d.s("读书笔记.md");
        fs::write(&src, "hello").unwrap();

        let c1 = copy_file_inner(&src).unwrap();
        assert!(c1.ends_with("读书笔记 副本.md"), "第一份副本命名不对：{}", c1);
        assert_eq!(fs::read_to_string(&c1).unwrap(), "hello");

        let c2 = copy_file_inner(&src).unwrap();
        assert!(c2.ends_with("读书笔记 副本 2.md"), "第二份副本命名不对：{}", c2);

        // 给副本再做副本，也不能撞名
        let c3 = copy_file_inner(&c1).unwrap();
        assert!(c3.ends_with("读书笔记 副本 副本.md"), "副本的副本命名不对：{}", c3);
    }

    #[test]
    fn copy_rejects_directory() {
        let d = TmpDir::new("copydir");
        let sub = d.s("子目录");
        fs::create_dir(&sub).unwrap();
        assert!(copy_file_inner(&sub).is_err());
    }

    #[test]
    fn rename_refuses_to_clobber_existing() {
        let d = TmpDir::new("rename");
        let a = d.s("a.md");
        let b = d.s("b.md");
        fs::write(&a, "AAA").unwrap();
        fs::write(&b, "BBB").unwrap();

        // 这是关键：fs::rename 本身会静默覆盖 b，我们必须挡住
        let err = rename_path_inner(&a, &b).unwrap_err();
        assert!(err.contains("已存在"), "报错信息不对：{}", err);
        assert_eq!(fs::read_to_string(&b).unwrap(), "BBB", "b.md 被覆盖了！");
        assert!(Path::new(&a).exists(), "a.md 不该消失");
    }

    #[test]
    fn rename_allows_case_only_change() {
        let d = TmpDir::new("case");
        let lower = d.s("readme.md");
        let upper = d.s("README.md");
        fs::write(&lower, "x").unwrap();
        // macOS 默认文件系统不区分大小写，upper 会「看起来已存在」，
        // 但它就是 lower 本身，必须放行
        rename_path_inner(&lower, &upper).unwrap();
        assert_eq!(fs::read_to_string(&upper).unwrap(), "x");
    }

    #[test]
    fn rename_rejects_missing_source() {
        let d = TmpDir::new("missing");
        assert!(rename_path_inner(&d.s("不存在.md"), &d.s("x.md")).is_err());
    }

    #[test]
    fn trash_removes_from_original_location() {
        let d = TmpDir::new("trash");
        let p = d.s("待删.md");
        fs::write(&p, "bye").unwrap();
        assert!(Path::new(&p).exists());

        trash_path_inner(&p).unwrap();
        // 原位置必须没了（东西在废纸篓里，这里不验证废纸篓内容——
        // trash crate 在 macOS 上不提供列举/恢复 API）
        assert!(!Path::new(&p).exists(), "文件还在原处，没进废纸篓");
    }

    #[test]
    fn trash_reports_missing_path() {
        let d = TmpDir::new("trashmissing");
        let err = trash_path_inner(&d.s("没有这个文件.md")).unwrap_err();
        assert!(err.contains("不存在"), "报错信息不对：{}", err);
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

    #[test]
    fn list_dir_sorts_dirs_first_and_hides_dotfiles() {
        let d = TmpDir::new("list");
        fs::write(d.join("b.md"), "").unwrap();
        fs::write(d.join("a.md"), "").unwrap();
        fs::create_dir(d.join("zzz")).unwrap();
        fs::write(d.join(".隐藏"), "").unwrap();

        let listing = list_dir_inner(&d.0.to_string_lossy());
        assert!(listing.error.is_none());
        let names: Vec<&str> = listing.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["zzz", "a.md", "b.md"], "排序或隐藏文件处理不对");
    }

    /// 符号链接识别（PRD §3.1.3-A ⑤）：目录链接、文件链接、断链三种都认。
    #[cfg(unix)]
    #[test]
    fn list_dir_marks_symlinks() {
        use std::os::unix::fs::symlink;

        let d = TmpDir::new("symlink");
        fs::create_dir(d.join("真实目录")).unwrap();
        fs::write(d.join("真实文件.md"), "x").unwrap();
        // 三种链接：指向目录、指向文件、指向不存在（断链）
        symlink(d.join("真实目录"), d.join("链接目录")).unwrap();
        symlink(d.join("真实文件.md"), d.join("链接文件.md")).unwrap();
        symlink(d.join("不存在"), d.join("断链")).unwrap();

        let listing = list_dir_inner(&d.0.to_string_lossy());
        let by_name = |n: &str| listing.entries.iter().find(|e| e.name == n).unwrap();

        // 目录链接：is_dir 跟随目标（true），link_target 是真实目录的 canonical
        let dir_link = by_name("链接目录");
        assert!(dir_link.is_symlink);
        assert!(dir_link.is_dir, "目录链接的 is_dir 应该跟随目标");
        assert!(!dir_link.link_broken);
        assert_eq!(
            dir_link.link_target.as_deref(),
            Some(fs::canonicalize(d.join("真实目录")).unwrap().to_str().unwrap())
        );

        // 文件链接：is_dir false
        let file_link = by_name("链接文件.md");
        assert!(file_link.is_symlink);
        assert!(!file_link.is_dir);
        assert!(!file_link.link_broken);

        // 断链：link_broken true，link_target None，当文件处理（不可展开）
        let broken = by_name("断链");
        assert!(broken.is_symlink);
        assert!(broken.link_broken, "目标不存在的链接必须标断链");
        assert!(broken.link_target.is_none());
        assert!(!broken.is_dir);

        // 普通条目不是链接
        assert!(!by_name("真实目录").is_symlink);
        assert!(!by_name("真实文件.md").is_symlink);
    }

    /// Finder 替身检测：.alias 扩展名 + 经典 alias 签名 + bookmark 签名都认。
    #[test]
    fn list_dir_marks_finder_aliases() {
        let d = TmpDir::new("alias");
        // 普通文件：不是替身
        fs::write(d.join("note.md"), "hello").unwrap();
        // .alias 扩展名：命中扩展名规则
        fs::write(d.join("目标 替身.alias"), "not-really-alias").unwrap();
        // 经典 alias 内容签名（前 4 字节 0，偏移 8 处 'alis'）
        let mut data = vec![0u8; 16];
        data[8..12].copy_from_slice(b"alis");
        fs::write(d.join("签名替身"), &data).unwrap();
        // 新版 bookmark 签名（Finder 替身实际格式，以 ASCII "book" 开头）
        let mut bookmark = vec![0u8; 16];
        bookmark[0..4].copy_from_slice(b"book");
        fs::write(d.join("bookmark替身"), &bookmark).unwrap();

        // 纯函数直接测
        assert!(looks_like_alias(&d.join("目标 替身.alias")));
        assert!(looks_like_alias(&d.join("签名替身")));
        assert!(looks_like_alias(&d.join("bookmark替身")));
        assert!(!looks_like_alias(&d.join("note.md")));

        // list_dir 集成：替身被标出来，普通文件不标
        let listing = list_dir_inner(&d.0.to_string_lossy());
        let by_name = |n: &str| listing.entries.iter().find(|e| e.name == n).unwrap();
        assert!(by_name("目标 替身.alias").is_alias);
        assert!(by_name("签名替身").is_alias);
        assert!(by_name("bookmark替身").is_alias);
        assert!(!by_name("note.md").is_alias);
        // 替身不是符号链接（它是普通文件）
        assert!(!by_name("目标 替身.alias").is_symlink);
    }

    /// 这个测试钉住两件事，都是 2026-08-07 实测出来的：
    ///
    /// 1. **我们自己的原子写会触发监听器。** 写 .md.tmp 再 rename，实测会收到 4 个事件
    ///    （Modify(Name) / Create(File) / Modify(Name) / Modify(Data)）。`.tmp` 过滤挡不住，
    ///    因为 rename 的**目标**就是 .md 本身。后果：前端无条件相信这个事件的话，
    ///    连续打字时会弹出「文件已被外部修改」，其实是自己写的。
    ///    修在前端（收到事件后读一次磁盘比内容），这里断言事件**会**来，钉住那个前提。
    ///
    /// 2. **FSEvents 报的路径是规范化过的。** 临时目录 /var/folders/... 会被报成
    ///    /private/var/folders/...，跟监听时传进去的路径不相等。修之前这个测试就是
    ///    因为这个超时失败的——所有事件都被路径比较静默丢掉了。这不只是测试环境的
    ///    问题：用户导入任何含符号链接的路径都会让外部修改检测彻底失效且不报错。
    #[test]
    fn own_atomic_write_does_fire_watcher_on_target_path() {
        use std::sync::mpsc;

        let d = TmpDir::new("watch-self");
        let p = d.join("笔记.md");
        fs::write(&p, "原始内容").unwrap();

        let (tx, rx) = mpsc::channel::<FileChangeEvent>();
        let _watcher = create_watcher(p.clone(), move |ev| {
            let _ = tx.send(ev);
        })
        .unwrap();

        write_md_file(&p.to_string_lossy(), "新内容").unwrap();

        // FSEvents 有延迟且会合并事件，给足 3 秒
        let ev = rx
            .recv_timeout(Duration::from_secs(3))
            .expect("自己写的文件也会触发监听事件——这正是前端要比内容的原因");
        assert_eq!(
            PathBuf::from(&ev.path),
            p,
            "上报的路径必须是监听时传进来的拼法（前端拿它跟 currentFile.path 比），不能是规范化后的"
        );

        // 顺带确认：内容确实写进去了，且 .tmp 没留下垃圾
        assert_eq!(fs::read_to_string(&p).unwrap(), "新内容");
        assert!(!d.join("笔记.md.tmp").exists(), ".tmp 应该被 rename 掉了");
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

    /// 目录监听器：在监听目录里新建文件必须收到事件（递归）。
    ///
    /// 修的是 PRD §5.2：Finder 里新建/删除文件，侧边栏不刷新。
    /// 跑在子线程 + recv_timeout——FSEvents 有延迟且会合并，给足 3 秒。
    /// 这个测试在 macOS 上稳定（现有单文件 watcher 测试同款模式）。
    #[test]
    fn dir_watcher_fires_on_create() {
        let d = TmpDir::new("dir-watch");
        let root = d.0.clone();
        fs::create_dir(root.join("sub")).unwrap();

        let root_s = root.to_string_lossy().to_string();
        let (tx, rx) = std::sync::mpsc::channel::<DirChangedEvent>();
        let _watcher = create_dir_watcher(&[root_s], move |ev| {
            let _ = tx.send(ev);
        })
        .unwrap();

        // 在子目录里新建一个文件——递归监听应该能收到
        fs::write(root.join("sub/新文件.md"), "hi").unwrap();

        let ev = rx
            .recv_timeout(Duration::from_secs(3))
            .expect("目录监听没收到新建文件事件——递归监听失效了");
        assert!(
            ev.path.contains("新文件.md"),
            "事件路径不对：{}",
            ev.path
        );

        // 反向验证：删除也必须有事件（不测了，同一条链路）
        let _ = ev;
    }

    /// 排除过滤：.tmp、.git、node_modules、target 等噪音不该触发刷新。
    #[test]
    fn dir_watcher_skips_noise_paths() {
        assert!(should_skip_dir_event(Path::new("/a/b/note.md.tmp")));
        assert!(should_skip_dir_event(Path::new("/proj/.git/HEAD")));
        assert!(should_skip_dir_event(Path::new("/proj/node_modules/pkg/index.js")));
        assert!(should_skip_dir_event(Path::new("/proj/.obsidian/workspace.json")));
        assert!(should_skip_dir_event(Path::new("/proj/target/debug/cathaya")));
        assert!(should_skip_dir_event(Path::new("/proj/target/release/deps/lib.rs")));
        assert!(!should_skip_dir_event(Path::new("/proj/note.md")));
        assert!(!should_skip_dir_event(Path::new("/proj/我的笔记/目录.md")));
        // 文件名本身以 . 开头（如 .gitignore）不算噪音段
        assert!(!should_skip_dir_event(Path::new("/proj/.gitignore")));
    }
}
