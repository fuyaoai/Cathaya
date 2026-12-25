// 源码模式纯逻辑回归测试（Cathaya-005）。
// 钉住：⌘/ 的切换方向，以及哪些文件能进源码态（HTML/PDF 不响应）。

import { describe, expect, it } from "vitest";
import { canUseSourceMode, nextView } from "./sourceMode";

describe("nextView", () => {
  it("缺省（从未切过）当作 wysiwyg → source", () => {
    expect(nextView(undefined)).toBe("source");
    expect(nextView("wysiwyg")).toBe("source");
  });

  it("source → wysiwyg（往返一轮回到原点）", () => {
    expect(nextView("source")).toBe("wysiwyg");
    expect(nextView(nextView("wysiwyg"))).toBe("wysiwyg");
  });
});

describe("canUseSourceMode", () => {
  it("草稿（path=null）能切", () => {
    expect(canUseSourceMode(null)).toBe(true);
  });

  it("Markdown 文件能切", () => {
    expect(canUseSourceMode("/notes/a.md")).toBe(true);
    expect(canUseSourceMode("/notes/a.markdown")).toBe(true);
    expect(canUseSourceMode("/notes/A.MD")).toBe(true);
  });

  it("HTML / PDF 不能切（只读渲染器，没有源码态）", () => {
    expect(canUseSourceMode("/notes/a.html")).toBe(false);
    expect(canUseSourceMode("/notes/a.htm")).toBe(false);
    expect(canUseSourceMode("/notes/a.pdf")).toBe(false);
    expect(canUseSourceMode("/notes/A.PDF")).toBe(false);
  });
});