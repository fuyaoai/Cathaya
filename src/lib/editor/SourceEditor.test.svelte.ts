// SourceEditor（源码模式）回归测试（Cathaya-005）。
//
// 钉住源码模式接进现有保存链的四条：
//   1. 挂载即显示 currentFile.content（源码原文）
//   2. 输入 → dirtyState / dirty / 字数 跟着变（走 markDirtyTick + commitSerialized）
//   3. 保存写盘的是 textarea 原文，**不二次序列化**（源码模式的核心价值）
//   4. 磁盘重载（revision++）→ textarea 跟着更新
//   5. 本地脏时收到外部修改 → 不覆盖用户输入（沿用 saveConflict 语义）

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { mount, unmount, flushSync } from "svelte";

/** 磁盘上的真实内容 */
const disk = new Map<string, string>();
let writeCalls: { path: string; content: string }[] = [];
/** file-changed 的回调（由 listen 注册时抓住） */
let fileChangedCb: ((e: { payload: { path: string; kind: string } }) => void) | null = null;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => {
    const path = args?.path as string;
    if (cmd === "read_file") {
      if (!disk.has(path)) return Promise.reject(new Error("not found"));
      return Promise.resolve({ path, content: disk.get(path) as string });
    }
    if (cmd === "write_file") {
      writeCalls.push({ path, content: args?.content as string });
      disk.set(path, args?.content as string);
      return Promise.resolve();
    }
    if (cmd === "file_exists") return Promise.resolve(true);
    return Promise.resolve(null);
  },
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, cb: (e: { payload: { path: string; kind: string } }) => void) => {
    if (name === "file-changed") fileChangedCb = cb;
    return Promise.resolve(() => {});
  },
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  confirm: () => Promise.resolve(true),
}));

import SourceEditor from "./SourceEditor.svelte";
import {
  currentFile,
  charCount,
  externalChangeNotice,
  saveFile,
  initFileSync,
  registerSerializeFlusher,
} from "../stores/cathaya.svelte";
import { tabs } from "../stores/tabs.svelte";

const PATH = "/notes/a.md";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let mounted: { app: ReturnType<typeof mount>; target: HTMLElement } | null = null;
let cleanupSync: (() => void) | null = null;

function resetStore() {
  disk.clear();
  writeCalls = [];
  fileChangedCb = null;
  tabs.list = [];
  tabs.activeId = null;
  currentFile.path = PATH;
  currentFile.content = "";
  currentFile.dirty = null;
  currentFile.dirtyState = false;
  currentFile.revision = 0;
  currentFile.pendingDir = null;
  externalChangeNotice.visible = false;
  charCount.chars = 0;
  charCount.words = 0;
}

function render(): HTMLTextAreaElement {
  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(SourceEditor, { target });
  flushSync();
  const ta = target.querySelector("textarea") as HTMLTextAreaElement | null;
  if (!ta) throw new Error("SourceEditor 没有渲染出 textarea");
  mounted = { app, target };
  return ta;
}

function type(ta: HTMLTextAreaElement, value: string) {
  ta.value = value;
  ta.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
}

beforeEach(resetStore);

afterEach(() => {
  if (mounted) {
    unmount(mounted.app);
    mounted.target.remove();
    mounted = null;
  }
  cleanupSync?.();
  cleanupSync = null;
});

describe("SourceEditor", () => {
  it("挂载即显示 currentFile.content（源码原文）", () => {
    currentFile.content = "# 标题\n正文一行";
    const ta = render();
    expect(ta.value).toBe("# 标题\n正文一行");
  });

  it("输入 → dirtyState / dirty / 字数跟着变", () => {
    currentFile.content = "原文";
    const ta = render();

    type(ta, "原文\n新加的一行");

    expect(currentFile.dirtyState).toBe(true);
    expect(currentFile.dirty).toBe("原文\n新加的一行");
    expect(charCount.chars).toBe("原文\n新加的一行".length);
  });

  it("保存写盘的是 textarea 原文，不二次序列化", async () => {
    currentFile.content = "原文";
    disk.set(PATH, "原文"); // CAS：磁盘和 content 一致才允许写
    const ta = render();

    type(ta, "原文\n我新打的字");
    await saveFile();

    expect(writeCalls).toHaveLength(1);
    expect(writeCalls[0].content).toBe("原文\n我新打的字");
    expect(currentFile.content).toBe("原文\n我新打的字");
    expect(currentFile.dirtyState).toBe(false);
  });

  it("磁盘重载（revision++）→ textarea 跟着更新", () => {
    currentFile.content = "旧内容";
    const ta = render();

    currentFile.content = "磁盘上的新内容";
    currentFile.revision += 1;
    flushSync();

    expect(ta.value).toBe("磁盘上的新内容");
  });

  it("挂载时接管 serializeFlusher：覆盖掉 Tiptap 卸载后残留的旧钩子", async () => {
    currentFile.content = "原文";
    disk.set(PATH, "原文");
    // 模拟 TiptapEditor 卸载后没清掉的旧 flusher——它会对已销毁的编辑器序列化
    registerSerializeFlusher(() => "STALE-FROM-TIPTAP");
    const ta = render();

    type(ta, "源码最新内容");
    await saveFile();

    // 写盘必须是源码原文，不能是被旧钩子顶掉的值
    expect(writeCalls[0].content).toBe("源码最新内容");
  });

  it("本地脏时收到外部修改：不覆盖用户输入，只弹提示条", async () => {
    disk.set(PATH, "原文");
    currentFile.content = "原文";

    // 用 initFileSync 把 file-changed 监听器注册起来（它内部 listen）
    cleanupSync = $effect.root(() => {
      initFileSync();
    });
    tabs.list = [{ id: "T", path: PATH, title: "a.md", dirty: false }];
    tabs.activeId = "T";
    flushSync();
    await sleep(30);

    const ta = render();
    type(ta, "用户正在写的内容"); // 本地脏

    // 磁盘被外部改了
    disk.set(PATH, "外部工具改过的内容");
    expect(fileChangedCb).not.toBeNull();
    fileChangedCb!({ payload: { path: PATH, kind: "change" } });
    await sleep(30);

    // 用户输入还在，没被外部内容顶掉
    expect(ta.value).toBe("用户正在写的内容");
    expect(currentFile.content).toBe("原文");
    expect(externalChangeNotice.visible).toBe(true);
  });
});