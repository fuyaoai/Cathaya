// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// Cathaya Tauri 2 入口
// 所有 #[tauri::command] 都放这里（不能放 lib.rs，原因见 lib.rs 注释）

use std::path::PathBuf;

use tauri::{AppHandle, Emitter, Manager, State};

// macOS 红绿灯重定位。放在这里（而不是 lib.rs）是因为它只服务于窗口创建流程，
// 和下面 builder 的 setup / on_window_event 是一件事。
#[cfg(target_os = "macos")]
mod traffic_lights;

use cathaya_lib::{
    copy_file_inner, create_dir_inner, create_dir_watcher, create_file_inner, create_watcher,
    delete_path_inner, list_dir_inner, list_files_in_dirs, load_state_inner, open_trash_inner,
    queue_pending_files, read_md_file, rename_path_inner, reveal_in_finder_inner, save_state_inner,
    search_content_in_dirs, trash_path_inner, write_md_file, ContentMatch, DirChangedEvent,
    DirListing, DirWatcherState, FileChangeEvent, FileListItem, FilePayload, PendingFiles,
    WatcherState,
};

/// 调试日志：只在 debug 构建输出。
///
/// 为什么要有它：Cathaya 是"零网络、隐私优先"的本地 app，release 包往 stderr
/// 打调试信息没有意义，而且 `take_pending_files` / `RunEvent::Opened` 里那两条
/// 会把**用户的文件路径**打进日志——那是不该出现在生产环境里的东西。
/// 包一层宏，release 构建里这些调用直接编译成空。
macro_rules! dprintln {
    ($($arg:tt)*) => {
        #[cfg(debug_assertions)]
        { eprintln!($($arg)*); }
    };
}

/// 后端 → 前端：「有文件要打开，来 take」
const OPEN_FILES_EVENT: &str = "cathaya://open-files";

/// 后端 → 前端：「窗口要关了，先把未保存的落盘」
const BEFORE_CLOSE_EVENT: &str = "cathaya://before-close";

// ===== 文件 IO =====
//
// 为什么这些命令写成 `#[tauri::command(async)]` 而不是裸的 `#[tauri::command]`：
//
// 裸写法在 Tauri 2 里等于 `ExecutionContext::Blocking`，宏展开出来是
// `let result = 函数(...)` —— **原地同步调用，全链路没有任何线程切换**
// （tauri-macros wrapper.rs:50/415 → tauri webview/mod.rs:1741 的 on_message
// → ipc/protocol.rs:35 的 message_handler，全都只是同步转发，没有一处 spawn）。
// 也就是说命令体直接跑在 IPC 投递线程上，在 macOS 上就是主线程/UI 线程。
// 读一个大文件或者遍历一个很深的目录期间，界面会僵住。
//
// 加上 `(async)` 之后，非 async 的 fn 会被丢到 tauri 的阻塞线程池（"sync_threadpool"），
// 函数签名一个字都不用改。
//
// 例外：watch_file / unwatch_file / take_pending_files 保持同步。
// 它们的参数里有 `State<'_, T>`（借用 InvokeMessage，搬到别的线程有生命周期问题），
// 而且函数体只是取个 mutex，本来就不阻塞。

#[tauri::command(async)]
fn read_file(path: String) -> Result<FilePayload, String> {
    let content = read_md_file(&path)?;
    let modified = std::fs::metadata(&path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64);
    Ok(FilePayload {
        path,
        content,
        modified,
    })
}

#[tauri::command(async)]
fn write_file(path: String, content: String) -> Result<(), String> {
    write_md_file(&path, &content)
}

/// 扫描一组文件夹，提取所有 `[[双链]]`。
///
/// 一次性扫完再返回，而不是让前端逐个文件 invoke——825 个文件逐个 IPC
/// 要好几秒，一次扫完是几十毫秒（和搜索用同一套遍历规则）。
#[tauri::command(async)]
fn scan_wiki_links(folders: Vec<String>) -> Vec<cathaya_core::wiki::FileLink> {
    let dirs: Vec<std::path::PathBuf> = folders.into_iter().map(std::path::PathBuf::from).collect();
    // 双链是锦上添花：解析万一再出问题，也要降级成「没有双链」，
    // 不能让整个应用跟着挂。2026-12-10 就是这么崩的——解析里越界 panic
    // 跑在 tokio worker 上，没人接，进程直接 abort，用户只看到「意外退出」。
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        cathaya_core::wiki::scan_wiki(&dirs)
    }))
    .unwrap_or_default()
}

/// 文件还在不在。
///
/// 用途：启动恢复标签时过滤掉已经被移动/删除的文件。以前不管三七二十一
/// 就按 saved 的 path 去打开，文件没了就会在控制台抛一句
/// "Failed to watch ...: No path was found."——用户看不懂，而且每次启动都弹。
#[tauri::command(async)]
fn file_exists(path: String) -> bool {
    std::path::Path::new(&path).exists()
}

// ===== 文件监听 =====

#[tauri::command]
fn watch_file(
    app: AppHandle,
    state: State<'_, WatcherState>,
    path: String,
) -> Result<(), String> {
    let pb = PathBuf::from(&path);

    {
        let guard = state.current.lock().unwrap();
        if let Some((existing, _)) = guard.as_ref() {
            if existing == &pb {
                return Ok(());
            }
        }
    }

    {
        let mut guard = state.current.lock().unwrap();
        *guard = None;
    }

    let app_clone = app.clone();
    let watcher = create_watcher(pb.clone(), move |event: FileChangeEvent| {
        let _ = app_clone.emit("file-changed", event);
    })?;

    {
        let mut guard = state.current.lock().unwrap();
        *guard = Some((pb, watcher));
    }

    Ok(())
}

#[tauri::command]
fn unwatch_file(state: State<'_, WatcherState>) -> Result<(), String> {
    let mut guard = state.current.lock().unwrap();
    *guard = None;
    Ok(())
}

// ===== 目录监听（PRD §5.2：Finder 改动 → 侧边栏自动刷新） =====

/// 设置/重建已导入文件夹的递归监听。
/// 前端在文件夹列表变化（导入/移出）后调用；内部重建整个 watcher。
#[tauri::command]
fn watch_folders(
    app: AppHandle,
    state: State<'_, DirWatcherState>,
    paths: Vec<String>,
) -> Result<(), String> {
    dprintln!("[DIRWATCH] watch_folders called with {} paths: {:?}", paths.len(), paths);
    {
        // drop 旧 watcher（重建，避免监听旧文件夹）
        let mut guard = state.watcher.lock().unwrap();
        *guard = None;
    }

    let app_clone = app.clone();
    let watcher = create_dir_watcher(&paths, move |event: DirChangedEvent| {
        let _ = app_clone.emit("dir-changed", event);
    })?;

    {
        let mut guard = state.watcher.lock().unwrap();
        *guard = Some(watcher);
    }
    Ok(())
}

// ===== 关窗落盘 =====

/// 前端保存完成（或用户确认放弃）后调用：真正销毁窗口。
/// 正常关闭流程：CloseRequested → 拦截 → 前端落盘 → close_ready → destroy。
#[tauri::command]
fn close_ready(window: tauri::Window) -> Result<(), String> {
    window.destroy().map_err(|e| e.to_string())
}

// ===== 文件系统操作 =====

#[tauri::command(async)]
fn list_dir(path: String) -> DirListing {
    list_dir_inner(&path)
}

#[tauri::command(async)]
fn create_dir(path: String) -> Result<(), String> {
    create_dir_inner(&path)
}

#[tauri::command(async)]
fn create_file(path: String) -> Result<(), String> {
    create_file_inner(&path)
}

/// 默认删除：挪进废纸篓，可在访达里「放回原处」
#[tauri::command(async)]
fn trash_path(path: String) -> Result<(), String> {
    trash_path_inner(&path)
}

/// 永久删除，前端必须先弹确认框
#[tauri::command(async)]
fn delete_path(path: String) -> Result<(), String> {
    delete_path_inner(&path)
}

/// 创建副本，返回新文件的路径（前端拿它来定位/高亮新项）
#[tauri::command(async)]
fn copy_file(path: String) -> Result<String, String> {
    copy_file_inner(&path)
}

#[tauri::command(async)]
fn rename_path(from: String, to: String) -> Result<(), String> {
    rename_path_inner(&from, &to)
}

#[tauri::command(async)]
fn reveal_in_finder(path: String) -> Result<(), String> {
    reveal_in_finder_inner(&path)
}

#[tauri::command(async)]
fn open_trash() -> Result<(), String> {
    open_trash_inner()
}

// ===== 持久化 =====

#[tauri::command(async)]
fn load_state(app: AppHandle, key: String) -> Result<serde_json::Value, String> {
    load_state_inner(&app, &key)
}

#[tauri::command(async)]
fn save_state(
    app: AppHandle,
    key: String,
    value: serde_json::Value,
) -> Result<(), String> {
    save_state_inner(&app, &key, value)
}

// ===== 内容搜索 =====

#[tauri::command(async)]
fn search_content(
    folders: Vec<String>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<ContentMatch>, String> {
    let lim = limit.unwrap_or(50);
    Ok(search_content_in_dirs(&folders, &query, lim))
}

/// ⌘P 的候选文件清单：一次调用递归列出全部可打开文件。
/// 替代旧前端「每个目录发一次 list_dir」的遍历（大目录上那是几百次 IPC）。
#[tauri::command(async)]
fn list_all_files(folders: Vec<String>) -> Vec<FileListItem> {
    list_files_in_dirs(&folders)
}

// ===== 从 Finder / 命令行打开文件 =====

/// 前端取走待打开的文件列表（取走即清空，所以不会重复打开）
#[tauri::command]
fn take_pending_files(state: State<'_, PendingFiles>) -> Vec<String> {
    let mut guard = state.paths.lock().unwrap();
    let taken = std::mem::take(&mut *guard);
    dprintln!("[CATHAYA PENDING] 前端取走 {} 个文件: {:?}", taken.len(), taken);
    taken
}

/// 收到文件 → 入队 → 通知前端 + 把窗口提到前面
fn accept_files(app: &AppHandle, paths: Vec<String>) {
    let state = app.state::<PendingFiles>();
    if !queue_pending_files(&state, paths) {
        return;
    }
    let _ = app.emit(OPEN_FILES_EVENT, ());
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

// ===== 入口 =====

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(WatcherState::default())
        .manage(PendingFiles::default())
        .manage(DirWatcherState::default())
        .on_window_event(|window, event| {
            // 关窗落盘（防丢字）：拦截 CloseRequested，让前端把未保存内容
            // 落盘之后再真正关窗。macOS 上 ⌘Q 也会关闭窗口 → 同样走到这里。
            // 前端流程：收到 cathaya://before-close → saveFile → 失败则确认 →
            // invoke close_ready → window.destroy()（destroy 不再触发本事件）。
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.emit(BEFORE_CLOSE_EVENT, ());
            }

            // 窗口尺寸一变，AppKit 就把标题栏容器重新布局一遍、把我们挪好的
            // 红绿灯冲回默认位置，所以这里必须重新摆一次。
            // 进/出全屏也走这个事件（少了这一处，出全屏后红绿灯就跳回去了）。
            #[cfg(target_os = "macos")]
            if matches!(event, tauri::WindowEvent::Resized(_)) {
                if let Ok(ns_window) = window.ns_window() {
                    traffic_lights::position(
                        ns_window,
                        traffic_lights::PAD_X,
                        traffic_lights::CENTER_Y,
                    );
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            read_file,
            write_file,
            watch_file,
            unwatch_file,
            file_exists,
            scan_wiki_links,
            watch_folders,
            close_ready,
            list_dir,
            create_dir,
            create_file,
            trash_path,
            delete_path,
            copy_file,
            rename_path,
            reveal_in_finder,
            open_trash,
            load_state,
            save_state,
            take_pending_files,
            search_content,
            list_all_files,
        ])
        .setup(|app| {
            dprintln!("[CATHAYA SETUP] start");
            if let Ok(dir) = app.path().app_data_dir() {
                let _ = std::fs::create_dir_all(&dir);
                dprintln!("[CATHAYA SETUP] data dir: {:?}", dir);
            }

            // 列所有 webview window
            let windows = app.webview_windows();
            dprintln!("[CATHAYA SETUP] webview windows count: {}", windows.len());
            for (label, _w) in windows.iter() {
                dprintln!("[CATHAYA SETUP]   - label: {}", label);
            }

            // 强制拿焦点 + 提到最前
            #[cfg(target_os = "macos")]
            {
                let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
                dprintln!("[CATHAYA SETUP] set activation policy Regular");
                if let Some(window) = app.get_webview_window("main") {
                    dprintln!("[CATHAYA SETUP] found 'main' window, showing");
                    let _ = window.show();
                    let _ = window.set_focus();
                    // 红绿灯挪进侧边栏卡片里（详见 traffic_lights.rs）
                    if let Ok(ns_window) = window.ns_window() {
                        traffic_lights::position(
                            ns_window,
                            traffic_lights::PAD_X,
                            traffic_lights::CENTER_Y,
                        );
                    }
                } else {
                    dprintln!("[CATHAYA SETUP] NO 'main' window found!");
                }
            }

            dprintln!("[CATHAYA SETUP] done");
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    // 命令行启动：`cathaya foo.md` / `open -a Cathaya foo.md`
    // （macOS 从 Finder 双击走的不是 argv，而是下面的 RunEvent::Opened）
    let argv: Vec<String> = std::env::args().skip(1).collect();
    if !argv.is_empty() {
        accept_files(app.handle(), argv);
    }

    app.run(|_app_handle, _event| {
        // macOS/iOS 专有：Finder 双击、拖到 Dock 图标、`open` 命令都走这里。
        // 注意它可能在 webview 就绪前就触发，所以只入队 + emit，不直接操作前端。
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = &_event {
            let paths: Vec<String> = urls
                .iter()
                .filter_map(|u| u.to_file_path().ok())
                .map(|p| p.to_string_lossy().to_string())
                .collect();
            dprintln!("[CATHAYA OPENED] {:?}", paths);
            accept_files(_app_handle, paths);
        }
    });
}
