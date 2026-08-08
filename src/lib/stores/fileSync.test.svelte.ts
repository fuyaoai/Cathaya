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

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "read_file") {
      const path = args?.path as string;
      const delay = readDelay.get(path) ?? 0;
      return new Promise((resolve) =>
        setTimeout(() => resolve({ path, content: `content-of:${path}` }), delay),
      );
    }
    if (cmd === "watch_file") {
      watchCalls.push(args?.path as string);
      return Promise.resolve();
    }
    // unwatch_file / load_state / save_state / write_file 都无所谓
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

import { currentFile, initFileSync } from "./cathaya.svelte";
import { tabs } from "./tabs.svelte";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function resetAll() {
  readDelay.clear();
  listenCount = 0;
  unlistenCount = 0;
  watchCalls = [];
  tabs.list = [];
  tabs.activeId = null;
  currentFile.path = null;
  currentFile.content = "";
  currentFile.dirty = null;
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
});
