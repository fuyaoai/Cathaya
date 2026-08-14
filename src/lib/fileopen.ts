// 「从系统打开文件」的三条入口，统一收在这里
//
//   1. Finder 双击 .md      → 后端 RunEvent::Opened → 入队 → emit cathaya://open-files
//   2. 命令行 / open -a     → 后端读 argv → 同样入队
//   3. 把文件拖到窗口上      → webview 的 onDragDropEvent
//
// 为什么 1/2 要「入队 + 通知」而不是后端直接 emit 路径：
// 双击启动时，系统给到文件的时机可能比 webview 加载完 JS 更早，那一下 emit
// 没人听，文件就丢了（表现是「双击了只弹个空白窗口」）。所以后端攒着，
// 前端一挂载就主动 take 一次，之后再来的靠事件触发 take。take 会清空队列，
// 所以「启动时 take」和「事件里 take」撞上了也不会重复打开。

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";

import { openFileInTab } from "./stores/tabs.svelte";
import { addFolder } from "./stores/sidebar.svelte";

const OPEN_FILES_EVENT = "cathaya://open-files";

const SUPPORTED_EXT = ["md", "markdown", "mdx", "txt", "text", "html", "htm", "pdf"];

function isSupportedFile(path: string): boolean {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return false;
  return SUPPORTED_EXT.includes(path.slice(dot + 1).toLowerCase());
}

/** 打开一批路径。最后一个会成为激活标签，符合「拖一堆进来，停在最后一个」的直觉 */
function openPaths(paths: string[]): void {
  for (const p of paths) {
    openFileInTab(p);
  }
}

/** 把后端攒着的文件全部取走并打开 */
async function drainPending(): Promise<void> {
  try {
    const paths = await invoke<string[]>("take_pending_files");
    if (paths.length > 0) openPaths(paths);
  } catch {
    // 浏览器里跑（没有 Tauri）时会走到这，正常，忽略
  }
}

/** 拖进来的东西：能认的当文件开，是文件夹就加到侧边栏，其余忽略 */
async function handleDropped(paths: string[]): Promise<void> {
  const files = paths.filter(isSupportedFile);
  const rest = paths.filter((p) => !isSupportedFile(p));

  if (files.length > 0) openPaths(files);

  for (const p of rest) {
    try {
      const listing = await invoke<{ error: string | null }>("list_dir", {
        path: p,
      });
      if (!listing.error) await addFolder(p);
    } catch {
      // 不是文件夹也读不了，就当没拖这个
    }
  }
}

/**
 * 在组件 onMount 里调用，返回值放进 onDestroy
 */
export function initFileOpen(): () => void {
  const unlisteners: Array<() => void> = [];
  let disposed = false;

  const track = (p: Promise<() => void>) => {
    p.then((un) => {
      // 已经卸载了才 resolve 的话，立刻退订，别留下野监听
      if (disposed) un();
      else unlisteners.push(un);
    }).catch(() => {});
  };

  track(listen(OPEN_FILES_EVENT, () => void drainPending()));
  track(
    getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type === "drop") {
        void handleDropped(event.payload.paths);
      }
    }),
  );

  // 启动时先捞一次：双击启动的文件此刻已经在队列里了
  void drainPending();

  return () => {
    disposed = true;
    for (const un of unlisteners) un();
    unlisteners.length = 0;
  };
}
