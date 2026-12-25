// 侧边栏内拖拽移动（PRD §3.1.3-A ② / Cathaya-003）的回归测试。
//
// 钉住的行为：
// 1. 落点判定：合法 / 拖到自己 / 拖进自己子目录 / 同名冲突 / 拖回原目录
// 2. 合法移动只走**一次** rename_path，且目标路径 = 目标目录 + 原文件名
// 3. 被拒绝的落点一个字节都不写盘（除了一次 file_exists 探测）
//
// 它防的失败方式：把目录拖进自己的子孙目录（文件系统层面会失败或造出环）、
// 拖拽覆盖掉同名文件（rename_path 会拒，但前端不该依赖报错来兜底）。

import { describe, expect, it, vi, beforeEach } from "vitest";

const mockTauri = vi.hoisted(() => ({
  calls: [] as { cmd: string; args?: unknown }[],
  /** 假装磁盘上已存在的路径（只影响 file_exists 的回答） */
  existing: new Set<string>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: { path?: string }) => {
    mockTauri.calls.push({ cmd, args });
    if (cmd === "file_exists") {
      return Promise.resolve(mockTauri.existing.has(args?.path ?? ""));
    }
    return Promise.resolve(null);
  },
  listen: () => Promise.resolve(() => {}),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  confirm: () => Promise.resolve(true),
  open: () => Promise.resolve(null),
}));

import { doDragMoveTo, moveDestOf, planSidebarMove } from "./dragMove";

beforeEach(() => {
  mockTauri.calls.length = 0;
  mockTauri.existing.clear();
});

describe("planSidebarMove（落点判定）", () => {
  it("合法移动：目标路径 = 目标目录 + 原文件名", () => {
    expect(moveDestOf("/lib/docs/a.md", "/lib/archive")).toBe("/lib/archive/a.md");
    // 目标目录带尾斜杠也照样拼对
    expect(moveDestOf("/lib/docs/a.md", "/lib/archive/")).toBe("/lib/archive/a.md");
    expect(planSidebarMove("/lib/docs/a.md", "/lib/archive", { destExists: false })).toEqual({
      kind: "move",
      to: "/lib/archive/a.md",
    });
  });

  it("拖到自己：拒绝", () => {
    expect(planSidebarMove("/lib/dir", "/lib/dir", { destExists: false })).toEqual({
      kind: "reject",
      reason: "self",
    });
  });

  it("拖进自己的子孙目录：拒绝（防把目录搬进自己肚子里）", () => {
    expect(planSidebarMove("/lib/dir", "/lib/dir/sub", { destExists: false })).toEqual({
      kind: "reject",
      reason: "into-self",
    });
    expect(planSidebarMove("/lib/dir", "/lib/dir/sub/deep/er", { destExists: false })).toEqual({
      kind: "reject",
      reason: "into-self",
    });
  });

  it("名字只是前缀不算子孙目录：/lib/di 不是 /lib/dir 的子目录", () => {
    expect(planSidebarMove("/lib/dir", "/lib/di", { destExists: false })).toEqual({
      kind: "move",
      to: "/lib/di/dir",
    });
  });

  it("目标已有同名条目：拒绝", () => {
    expect(planSidebarMove("/lib/docs/a.md", "/lib/other", { destExists: true })).toEqual({
      kind: "reject",
      reason: "exists",
    });
  });

  it("拖回原目录：no-op（不是错误）", () => {
    expect(planSidebarMove("/lib/docs/a.md", "/lib/docs", { destExists: false })).toEqual({
      kind: "noop",
      reason: "same-parent",
    });
  });
});

describe("doDragMoveTo（落点执行）", () => {
  it("合法移动：只调用一次 rename_path，from/to 都对", async () => {
    const to = await doDragMoveTo("/lib/docs/a.md", "/lib/archive");

    expect(to).toBe("/lib/archive/a.md");
    const renames = mockTauri.calls.filter((c) => c.cmd === "rename_path");
    expect(renames).toHaveLength(1);
    expect(renames[0].args).toEqual({ from: "/lib/docs/a.md", to: "/lib/archive/a.md" });
  });

  it("被拒绝的落点：一次 rename_path 都不发", async () => {
    mockTauri.existing.add("/lib/other/a.md");

    expect(await doDragMoveTo("/lib/a.md", "/lib/a.md")).toBeNull(); // 自己
    expect(await doDragMoveTo("/lib/dir", "/lib/dir/sub")).toBeNull(); // 自己子目录
    expect(await doDragMoveTo("/lib/a.md", "/lib/other")).toBeNull(); // 同名冲突

    expect(mockTauri.calls.filter((c) => c.cmd === "rename_path")).toHaveLength(0);
  });

  it("拖回原目录：no-op，不写盘", async () => {
    expect(await doDragMoveTo("/lib/docs/a.md", "/lib/docs")).toBeNull();
    expect(mockTauri.calls.filter((c) => c.cmd === "rename_path")).toHaveLength(0);
  });
});