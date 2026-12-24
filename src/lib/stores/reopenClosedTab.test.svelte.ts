// ⌘⇧T 重开最近关闭的标签（PRD §3.1.6 / Cathaya-002）的回归测试。
//
// 钉住的行为：
// 1. 关闭 → reopenClosedTab() 恢复原路径；多标签时按 LIFO（后关的先回来）
// 2. 没有可重开的：什么都不改（列表和激活标签都不动）
// 3. 单文件模式下重开 = 把唯一那个标签切回该文件，不会多出第二个标签
// 4. 关了之后又删掉的文件被跳过（不开打不开的幽灵标签）
// 5. ⌘⇧T 真的接到 reopenClosedTab 上（走 shortcuts 的 onGlobalKeydown，
//    不是只测纯函数——键位接线坏了这里必须红）

import { describe, expect, it, vi, beforeEach } from "vitest";

// file_exists 的返回值可控：reopenClosedTab 会先探一次文件还在不在。
// 最近关闭栈是模块内内存态、没有 reset 出口，测试用它把栈冲干净。
const mockTauri = vi.hoisted(() => ({ missingPaths: [] as string[] }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd?: string, args?: { path?: string }) =>
    Promise.resolve(
      cmd === "file_exists" ? !mockTauri.missingPaths.includes(args?.path ?? "") : null,
    ),
  listen: () => Promise.resolve(() => {}),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  confirm: () => Promise.resolve(true),
  open: () => Promise.resolve(null),
}));

import { onGlobalKeydown, type ShortcutActions } from "../shortcuts";
import { closeTab, newTab, reopenClosedTab, tabs } from "./tabs.svelte";
import { settings } from "./settings.svelte";

function tab(id: string, path: string) {
  return { id, path, title: path.split("/").pop() as string, dirty: false };
}

/** 冲掉上一轮测试留在栈里的路径：探成"都不存在"→ 只丢栈不开标签。 */
async function clearRecentlyClosed() {
  mockTauri.missingPaths = ["/x/a.md", "/x/b.md", "/x/c.md", "/x/甲.md"];
  for (let i = 0; i < 3; i++) await reopenClosedTab();
  mockTauri.missingPaths = [];
}

beforeEach(async () => {
  await clearRecentlyClosed();
  settings.useTabs = true;
  tabs.list = [];
  tabs.activeId = null;
});

describe("reopenClosedTab", () => {
  it("关闭后重开恢复原路径，多标签按 LIFO", async () => {
    tabs.list = [tab("t1", "/x/a.md"), tab("t2", "/x/b.md"), tab("t3", "/x/c.md")];
    tabs.activeId = "t1";

    await closeTab("t1"); // 先关 a
    await closeTab("t2"); // 再关 b —— b 才是"最近关闭"
    expect(tabs.list.map((t) => t.path)).toEqual(["/x/c.md"]);

    await reopenClosedTab();
    expect(tabs.list.map((t) => t.path)).toEqual(["/x/c.md", "/x/b.md"]);
    expect(tabs.activeId).toBe(tabs.list[1].id);

    await reopenClosedTab();
    expect(tabs.list.map((t) => t.path)).toEqual(["/x/c.md", "/x/b.md", "/x/a.md"]);
  });

  it("没有可重开的：列表和激活标签都不动", async () => {
    tabs.list = [tab("only", "/x/a.md")];
    tabs.activeId = "only";

    await reopenClosedTab();

    expect(tabs.list).toHaveLength(1);
    expect(tabs.list[0].path).toBe("/x/a.md");
    expect(tabs.activeId).toBe("only");
  });

  it("单文件模式：重开是切回那个文件，不会多出第二个标签", async () => {
    settings.useTabs = false;
    tabs.list = [tab("t1", "/x/甲.md")];
    tabs.activeId = "t1";

    await closeTab("t1");
    // App.closeActiveTabAction 的补充逻辑：单文件模式关完立刻补一个空白标签
    newTab();
    expect(tabs.list).toHaveLength(1);
    expect(tabs.list[0].path).toBeNull();

    await reopenClosedTab();

    expect(tabs.list).toHaveLength(1);
    expect(tabs.list[0].path).toBe("/x/甲.md");
    expect(tabs.activeId).toBe(tabs.list[0].id);
  });

  it("关掉之后又删掉的文件：跳过它，接着重开上一个", async () => {
    tabs.list = [tab("t1", "/x/a.md"), tab("t2", "/x/b.md")];
    tabs.activeId = "t1";
    await closeTab("t1");
    await closeTab("t2");

    mockTauri.missingPaths = ["/x/b.md"]; // b 在关闭之后被删了
    await reopenClosedTab();

    expect(tabs.list.map((t) => t.path)).toEqual(["/x/a.md"]);
  });

  it("⌘⇧T 真的触发重开（走 shortcuts 的 onGlobalKeydown）", async () => {
    tabs.list = [tab("t1", "/x/a.md"), tab("t2", "/x/b.md")];
    tabs.activeId = "t2";
    await closeTab("t2");
    expect(tabs.list.map((t) => t.path)).toEqual(["/x/a.md"]);

    const actions = {
      settingsOpen: () => false,
      anyOverlayOpen: () => false,
    } as unknown as ShortcutActions;
    const e = new KeyboardEvent("keydown", {
      key: "T",
      metaKey: true,
      shiftKey: true,
      cancelable: true,
    });

    onGlobalKeydown(e, actions);

    expect(e.defaultPrevented).toBe(true);
    await vi.waitFor(() =>
      expect(tabs.list.map((t) => t.path)).toEqual(["/x/a.md", "/x/b.md"]),
    );
  });
});