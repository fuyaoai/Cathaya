// initFileSync 的竞态回归测试
//
// 被测的 bug（两个，同一个根因）：
//   cathaya.svelte.ts 的 $effect 里调 loadFile(tab.path) **没有 await**，
//   而 loadFile 在两个 await 之后才去写模块级状态（currentFile、
//   unlistenFileChanged）。快速切标签时会有两个 loadFile 同时在飞：
//
//   ① 监听器泄漏：第二次 effect 跑的时候，第一次的 loadFile 还没执行到
//      `unlistenFileChanged = await listen(...)`，所以变量还是 null，
//      「取消旧监听」那段什么也没取消。两个 loadFile 各自 listen 成功后
//      都往同一个变量上赋值，先到的那个监听器再也没人能取消它了。
//      连续切 N 次标签就漏 N-1 个，每来一次 file-changed 事件就多跑一遍
//      handleFileChanged（每遍都会 read_file 一次）。
//
//   ② 旧内容盖新内容：慢的那个 read_file 后返回，就把 currentFile
//      整个覆盖成**已经切走的那个文件**。这个更严重——界面显示的是 B 标签，
//      内容却是 A 的，接着自动保存会把 A 的内容写进…… 实际是写进 currentFile.path
//      也就是 A，但用户看到的是 B 高亮，等于内容和标签错位。
//
// 测法：把 read_file 的返回延迟做成可控的（A 慢、B 快），中间不 await，
// 直接改 tabs.activeId + flushSync 逼 effect 同步跑两遍。

import { describe, expect, it, vi, beforeEach } from "vitest";
import { flushSync } from "svelte";

/** 每个路径的 read_file 人为延迟，毫秒 */
const readDelay = new Map<string, number>();
/** listen / unlisten 的次数，用来查泄漏 */
let listenCount = 0;
let unlistenCount = 0;
/** watch_file 被调用的路径顺序 */
let watchCalls: string[] = [];
/** write_file 收到的参数（测保存路径用） */
let writeCalls: { path: string; content: string }[] = [];
/**
 * 磁盘上的真实内容。默认按路径造一个假值。
 *
 * 需要显式设置的原因：saveFile 现在会在写盘前先 read_file 做 compare-and-swap
 * （2026-12-08 修「外部修改被静默覆盖」），所以测试必须让"磁盘内容"和
 * currentFile.content 对得上，否则会被判定为冲突而不写。
 */
const diskContent = new Map<string, string>();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "read_file") {
      const path = args?.path as string;
      const delay = readDelay.get(path) ?? 0;
      const content = diskContent.get(path) ?? `content-of:${path}`;
      return new Promise((resolve) =>
        setTimeout(() => resolve({ path, content }), delay),
      );
    }
    if (cmd === "watch_file") {
      watchCalls.push(args?.path as string);
      return Promise.resolve();
    }
    if (cmd === "file_exists") {
      // 默认都当成存在；需要模拟"文件已被移走"的用例自己覆盖
      return Promise.resolve(true);
    }
    if (cmd === "write_file") {
      writeCalls.push({
        path: args?.path as string,
        content: args?.content as string,
      });
      return Promise.resolve();
    }
    // unwatch_file / load_state / save_state 都无所谓
    return Promise.resolve(null);
  },
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: () => {
    listenCount++;
    return Promise.resolve(() => {
      unlistenCount++;
    });
  },
}));

// plugin-dialog 只有关标签失败时才用得到，这里不会走到
vi.mock("@tauri-apps/plugin-dialog", () => ({
  confirm: () => Promise.resolve(true),
}));

import {
  currentFile,
  initFileSync,
  markDirtyTick,
  commitSerialized,
  saveFile,
  registerSerializeFlusher,
} from "./cathaya.svelte";
import { tabs } from "./tabs.svelte";
import { sidebar } from "./sidebar.svelte";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function resetAll() {
  readDelay.clear();
  diskContent.clear();
  listenCount = 0;
  unlistenCount = 0;
  watchCalls = [];
  writeCalls = [];
  tabs.list = [];
  tabs.activeId = null;
  currentFile.path = null;
  currentFile.content = "";
  currentFile.dirty = null;
  currentFile.dirtyState = false;
  sidebar.recent = [];
}

describe("initFileSync 快速切标签", () => {
  beforeEach(resetAll);

  it("慢的那次 read_file 后返回，也不能覆盖已经切走的标签", async () => {
    readDelay.set("/a.md", 60);
    readDelay.set("/b.md", 5);

    const cleanup = $effect.root(() => {
      initFileSync();
    });

    tabs.list = [
      { id: "A", path: "/a.md", title: "a.md", dirty: false },
      { id: "B", path: "/b.md", title: "b.md", dirty: false },
    ];
    tabs.activeId = "A";
    flushSync(); // effect 跑第一遍 → loadFile("/a.md") 起飞，60ms 后落地

    tabs.activeId = "B";
    flushSync(); // effect 跑第二遍 → loadFile("/b.md") 起飞，5ms 后落地

    await sleep(150); // 两个都落地了

    expect(currentFile.path).toBe("/b.md");
    expect(currentFile.content).toBe("content-of:/b.md");

    cleanup();
  });

  it("不该漏下没人取消的 file-changed 监听器", async () => {
    readDelay.set("/a.md", 60);
    readDelay.set("/b.md", 5);

    const cleanup = $effect.root(() => {
      initFileSync();
    });

    tabs.list = [
      { id: "A", path: "/a.md", title: "a.md", dirty: false },
      { id: "B", path: "/b.md", title: "b.md", dirty: false },
    ];
    tabs.activeId = "A";
    flushSync();
    tabs.activeId = "B";
    flushSync();

    await sleep(150);

    // 任何时刻最多该有一个活着的监听器
    expect(listenCount - unlistenCount).toBeLessThanOrEqual(1);

    cleanup();
  });

  it("最后一次 watch_file 必须是当前激活的那个文件", async () => {
    readDelay.set("/a.md", 60);
    readDelay.set("/b.md", 5);

    const cleanup = $effect.root(() => {
      initFileSync();
    });

    tabs.list = [
      { id: "A", path: "/a.md", title: "a.md", dirty: false },
      { id: "B", path: "/b.md", title: "b.md", dirty: false },
    ];
    tabs.activeId = "A";
    flushSync();
    tabs.activeId = "B";
    flushSync();

    await sleep(150);

    expect(watchCalls.at(-1)).toBe("/b.md");

    cleanup();
  });

  /**
   * 回归测试（2026-11-02 用户实测：点 PDF 必现 effect_update_depth_exceeded）：
   * PDF 分支的状态写入跑在 initFileSync effect 的同步跟踪段内，
   * addToRecent 先读后写 sidebar.recent——不包 untrack 的话 recent 变成
   * effect 依赖，而 openedAt = Date.now() 每次都是新值，effect 无限自触发。
   * 这个用例在缺少 untrack 时会把 flushSync 打进深度循环而失败。
   */
  it("PDF 打开：同步段写入不把 recent 变成 effect 依赖（防深度循环）", async () => {
    const cleanup = $effect.root(() => {
      initFileSync();
    });

    tabs.list = [{ id: "P", path: "/p/文件.pdf", title: "文件.pdf", dirty: false }];
    tabs.activeId = "P";
    flushSync(); // PDF 分支在此同步执行
    await sleep(50);

    expect(currentFile.path).toBe("/p/文件.pdf");
    expect(sidebar.recent.map((r) => r.name)).toEqual(["文件.pdf"]);
    // PDF / HTML 是只读的，不该注册文件监听（2026-12-09 改）：
    // 监听它们在 iCloud 占位文件、权限受限目录下会失败并抛未捕获的 Promise 错误。
    expect(watchCalls).not.toContain("/p/文件.pdf");

    cleanup();
  });
});

// ===== dirty 语义（编辑器性能改造后：dirtyState 实时 + dirty 防抖快照） =====

describe("dirty 语义（markDirtyTick / commitSerialized / saveFile）", () => {
  beforeEach(resetAll);

  it("markDirtyTick 实时置脏，commitSerialized 更新快照、改回磁盘版清空", () => {
    currentFile.path = "/a.md";
    currentFile.content = "磁盘版";
    tabs.list = [{ id: "T", path: "/a.md", title: "a.md", dirty: false }];
    tabs.activeId = "T";

    // 每键调用：O(1) 置脏，点亮 tab 小圆点
    markDirtyTick();
    expect(currentFile.dirtyState).toBe(true);
    expect(tabs.list[0].dirty).toBe(true);

    // 防抖序列化后：快照更新为最新内容，脏标志保持
    commitSerialized("新内容");
    expect(currentFile.dirty).toBe("新内容");
    expect(currentFile.dirtyState).toBe(true);
    expect(tabs.list[0].dirty).toBe(true);

    // 用户把内容改回磁盘版本：快照和脏标志一起清
    commitSerialized("磁盘版");
    expect(currentFile.dirty).toBeNull();
    expect(currentFile.dirtyState).toBe(false);
    expect(tabs.list[0].dirty).toBe(false);
  });

  it("saveFile 保存前强制序列化，防抖窗口里的内容不丢", async () => {
    currentFile.path = "/a.md";
    currentFile.content = "磁盘版";
    // 磁盘上就是"磁盘版"——CAS 检查要能通过对，才轮得到测序列化
    diskContent.set("/a.md", "磁盘版");
    // 模拟：序列化防抖（300ms）还没跑，dirty 是过期快照
    currentFile.dirty = "旧快照";
    currentFile.dirtyState = true;
    tabs.list = [{ id: "T", path: "/a.md", title: "a.md", dirty: true }];
    tabs.activeId = "T";

    // 注册假的编辑器 flusher：立即序列化返回"最新内容"
    registerSerializeFlusher(() => "最新内容");

    await saveFile();

    // 写盘的是编辑器最新内容，不是过期快照
    expect(writeCalls).toHaveLength(1);
    expect(writeCalls[0].content).toBe("最新内容");
    expect(currentFile.content).toBe("最新内容");
    expect(currentFile.dirty).toBeNull();
    expect(currentFile.dirtyState).toBe(false);
    expect(tabs.list[0].dirty).toBe(false);
  });
});
