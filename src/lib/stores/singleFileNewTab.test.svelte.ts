// 单文件模式下「新建文档」的回归测试（2026-12-15）。
//
// 被测的 bug：settings.useTabs === false 时，所有新建入口（顶栏 ＋ / ⌘N /
// 文件夹右键「新建文件」/ 欢迎页主按钮）都走 newTab(null, { pendingDir })，
// 而 newTab 的单文件守卫只处理了「有 path 就 switchSingleTabTo」——
// path 是 null 时直接 return 当前标签，什么也没发生。
// 修法：无 path 但有 pendingDir → 把唯一那个标签就地重置成草稿。

import { describe, expect, it, vi, beforeEach } from "vitest";
import { flushSync } from "svelte";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => Promise.resolve(null),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  confirm: () => Promise.resolve(true),
  open: () => Promise.resolve(null),
}));

import { newTab, tabs, registerSaveFlusher } from "./tabs.svelte";
import { settings } from "./settings.svelte";

let flushCalls = 0;

beforeEach(() => {
  settings.useTabs = false;
  tabs.list = [];
  tabs.activeId = null;
  flushCalls = 0;
  // 模拟真实 saveFile 的成功路径：落盘后会把 tab.dirty 清掉
  registerSaveFlusher(async () => {
    flushCalls += 1;
    for (const t of tabs.list) t.dirty = false;
  });
});

describe("单文件模式 · 新建文档", () => {
  it("已有打开的文件时，newTab(null, { pendingDir }) 把它就地变成草稿", async () => {
    tabs.list = [
      { id: "t1", path: "/x/甲.md", title: "甲.md", dirty: false },
    ];
    tabs.activeId = "t1";

    newTab(null, { pendingDir: "/x" });
    flushSync();
    await Promise.resolve();

    expect(tabs.list.length).toBe(1);
    expect(tabs.list[0].path).toBeNull();
    expect(tabs.list[0].pendingDir).toBe("/x");
    expect(tabs.list[0].title).toBe("未命名");
    expect(tabs.activeId).toBe("t1");
  });

  it("当前文件有未保存改动：先落盘再重置", async () => {
    tabs.list = [
      { id: "t1", path: "/x/甲.md", title: "甲.md", dirty: true },
    ];
    tabs.activeId = "t1";

    newTab(null, { pendingDir: "/x" });
    await Promise.resolve();
    await Promise.resolve();

    expect(flushCalls).toBe(1);
    expect(tabs.list[0].path).toBeNull();
  });

  it("落盘失败（dirty 还在）：不重置，宁可这次新建不生效也不丢字", async () => {
    tabs.list = [
      { id: "t1", path: "/x/甲.md", title: "甲.md", dirty: true },
    ];
    tabs.activeId = "t1";
    registerSaveFlusher(async () => {
      flushCalls += 1;
    });

    newTab(null, { pendingDir: "/x" });
    await Promise.resolve();
    await Promise.resolve();

    expect(flushCalls).toBe(1);
    expect(tabs.list[0].path).toBe("/x/甲.md");
    expect(tabs.list[0].pendingDir).toBeUndefined();
  });

  it("空标签列表时照常新建一个草稿标签（回归：启动那条路不受影响）", () => {
    const id = newTab(null, { pendingDir: "/x" });
    expect(tabs.list.length).toBe(1);
    expect(tabs.list[0].id).toBe(id);
    expect(tabs.list[0].pendingDir).toBe("/x");
  });

  it("多标签模式下行为不变：真的新建第二个草稿标签", () => {
    settings.useTabs = true;
    tabs.list = [
      { id: "t1", path: "/x/甲.md", title: "甲.md", dirty: false },
    ];
    tabs.activeId = "t1";

    newTab(null, { pendingDir: "/x" });

    expect(tabs.list.length).toBe(2);
    expect(tabs.list[1].pendingDir).toBe("/x");
    expect(tabs.activeId).toBe(tabs.list[1].id);
  });
});
