// 保存冲突（compare-and-swap）回归测试
//
// 被测的 bug（2026-12-08 发现）：
//   旧 saveFile() 全程不看 externalChangeNotice——磁盘上的文件被外部改了
//   （agent、同步盘、别的编辑器），界面会挂一条「磁盘上的文件已被外部修改」，
//   但自动保存照样把本地内容直接写回去，**静默覆盖**掉对方的改动。
//   提示条也只在 reloadFromDisk / 「保留我的改动」时清除，覆盖之后还挂在屏幕上。
//
// 修法：写之前读一次盘，和「我上次落盘的内容」比对。分叉了就拒绝静默写。
//
// 这组测试钉住四条：
//   1. 磁盘没变 → 正常写
//   2. 磁盘被外部改了 → 不写，弹冲突
//   3. 用户选「保留我的改动」→ 强写，绕过检查
//   4. 写成功后，过时的冲突提示要消失

import { describe, expect, it, vi, beforeEach } from "vitest";

/** 磁盘上的真实内容（测试可随意改） */
const disk = new Map<string, string>();
/** write_file 收到的调用 */
let writeCalls: { path: string; content: string }[] = [];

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
    return Promise.resolve(null);
  },
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  confirm: () => Promise.resolve(true),
}));

import {
  currentFile,
  externalChangeNotice,
  saveFile,
  keepLocalAndOverwriteDisk,
} from "./cathaya.svelte";

const PATH = "/notes/a.md";

function reset() {
  disk.clear();
  writeCalls = [];
  currentFile.path = PATH;
  currentFile.content = "v1 原始内容";
  currentFile.dirty = "v1 原始内容 + 我新打的字";
  currentFile.dirtyState = true;
  externalChangeNotice.visible = false;
  externalChangeNotice.path = "";
  externalChangeNotice.kind = "";
}

describe("saveFile 的 compare-and-swap", () => {
  beforeEach(reset);

  it("磁盘没变 → 正常写入", async () => {
    disk.set(PATH, "v1 原始内容"); // 和 currentFile.content 一致

    await saveFile();

    expect(writeCalls).toHaveLength(1);
    expect(writeCalls[0].content).toBe("v1 原始内容 + 我新打的字");
    expect(currentFile.dirtyState).toBe(false);
    expect(externalChangeNotice.visible).toBe(false);
  });

  it("磁盘被外部改过 → 拒绝静默写入，弹冲突", async () => {
    disk.set(PATH, "v1 原始内容，但 agent 又加了一段"); // 分叉

    await saveFile();

    // 核心断言：一个字都没写进去
    expect(writeCalls).toHaveLength(0);
    expect(externalChangeNotice.visible).toBe(true);
    expect(externalChangeNotice.kind).toBe("write");
    // 本地改动还在，没被清掉（用户还能选保留）
    expect(currentFile.dirtyState).toBe(true);
  });

  it("用户选「保留我的改动」→ 强写，不再被 CAS 拦住", async () => {
    disk.set(PATH, "v1 原始内容，但 agent 又加了一段");

    keepLocalAndOverwriteDisk();
    await new Promise((r) => setTimeout(r, 10)); // keepLocal 内部不 await

    expect(writeCalls).toHaveLength(1);
    expect(writeCalls[0].content).toBe("v1 原始内容 + 我新打的字");
    expect(externalChangeNotice.visible).toBe(false);
  });

  it("写成功后，残留的过时冲突提示要消失", async () => {
    // 上一轮留下的提示条
    externalChangeNotice.visible = true;
    externalChangeNotice.path = PATH;
    externalChangeNotice.kind = "change";
    disk.set(PATH, "v1 原始内容"); // 磁盘其实没分叉

    await saveFile();

    expect(writeCalls).toHaveLength(1);
    expect(externalChangeNotice.visible).toBe(false);
  });

  it("读盘失败时不要拦住保存（让 write_file 自己去报错）", async () => {
    disk.clear(); // read_file 会 reject
    // 这种情况下磁盘读不到，但我们仍然尝试写，由后端决定成败
    await saveFile();
    expect(writeCalls).toHaveLength(1);
  });
});
