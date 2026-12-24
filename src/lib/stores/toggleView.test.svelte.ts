// ⌘/ 切视图（tabs.toggleActiveTabView）回归测试（Cathaya-005）。
//
// 钉住：
//   1. 切视图前先 flush 落盘（脏标签 → flushSave 被调一次）——不落盘会丢防抖窗口里的字
//   2. wysiwyg ⇄ source 往返
//   3. HTML/PDF 不响应（只读渲染器没有源码态）
//   4. 欢迎页 / 空白标签（既没 path 也没 pendingDir）不响应
//   5. 草稿（有 pendingDir、没 path）能切
//   6. 单文件模式同样能切

import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => Promise.resolve(null),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  confirm: () => Promise.resolve(true),
}));

import { tabs, registerSaveFlusher, toggleActiveTabView } from "./tabs.svelte";
import { settings } from "./settings.svelte";
import { onGlobalKeydown, type ShortcutActions } from "../shortcuts";

let flushCalls = 0;

beforeEach(() => {
  flushCalls = 0;
  tabs.list = [];
  tabs.activeId = null;
  settings.useTabs = true;
  // 真 saveFile 成功后会把 dirty 清掉——这里模拟这条路径
  registerSaveFlusher(async () => {
    flushCalls += 1;
    for (const t of tabs.list) t.dirty = false;
  });
});

function addTab(patch: Partial<(typeof tabs.list)[number]>): string {
  const tab = {
    id: "t1",
    path: "/notes/a.md",
    title: "a.md",
    dirty: false,
    ...patch,
  };
  tabs.list = [tab];
  tabs.activeId = tab.id;
  return tab.id;
}

describe("toggleActiveTabView", () => {
  it("脏标签：先 flush 落盘，再把视图切到 source", async () => {
    addTab({ dirty: true });

    await toggleActiveTabView();

    expect(flushCalls).toBe(1);
    expect(tabs.list[0].view).toBe("source");
  });

  it("干净标签：不用 flush，视图照样切", async () => {
    addTab({ dirty: false });

    await toggleActiveTabView();

    expect(flushCalls).toBe(0);
    expect(tabs.list[0].view).toBe("source");
  });

  it("wysiwyg ⇄ source 往返一轮回到原点", async () => {
    addTab({ view: "source" });

    await toggleActiveTabView();
    expect(tabs.list[0].view).toBe("wysiwyg");

    await toggleActiveTabView();
    expect(tabs.list[0].view).toBe("source");
  });

  it("HTML / PDF 不响应：不切、也不 flush", async () => {
    addTab({ path: "/notes/a.html", dirty: true });
    await toggleActiveTabView();
    expect(tabs.list[0].view).toBeUndefined();
    expect(flushCalls).toBe(0);

    tabs.list[0].path = "/notes/a.pdf";
    await toggleActiveTabView();
    expect(tabs.list[0].view).toBeUndefined();
    expect(flushCalls).toBe(0);
  });

  it("欢迎页 / 空白标签（没 path 也没 pendingDir）不响应", async () => {
    addTab({ path: null, pendingDir: undefined });

    await toggleActiveTabView();

    expect(tabs.list[0].view).toBeUndefined();
    expect(flushCalls).toBe(0);
  });

  it("草稿（有 pendingDir）能切到 source", async () => {
    addTab({ path: null, pendingDir: "/notes", title: "未命名" });

    await toggleActiveTabView();

    expect(tabs.list[0].view).toBe("source");
  });

  it("单文件模式下同样能切", async () => {
    settings.useTabs = false;
    addTab({ path: "/notes/甲.md" });

    await toggleActiveTabView();

    expect(tabs.list).toHaveLength(1);
    expect(tabs.list[0].view).toBe("source");
  });

  it("⌘/ 快捷键走通整条链：拦掉默认行为 + 视图切到 source", async () => {
    addTab({ path: "/notes/a.md" });
    const actions = {
      settingsOpen: () => false,
      anyOverlayOpen: () => false,
      toggleView: () => void toggleActiveTabView(),
    } as unknown as ShortcutActions;

    const e = new KeyboardEvent("keydown", {
      key: "/",
      metaKey: true,
      cancelable: true,
    });
    onGlobalKeydown(e, actions);
    await Promise.resolve();
    await Promise.resolve();

    expect(e.defaultPrevented).toBe(true);
    expect(tabs.list[0].view).toBe("source");
  });
});