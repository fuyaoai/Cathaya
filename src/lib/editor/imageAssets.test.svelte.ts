// 图片本地路径解析：相对路径 → asset:// URL（Markdown 正文图不显示的修复）

import { beforeEach, describe, expect, it } from "vitest";
import { Editor } from "@tiptap/core";
import { decodeImageSrc, isLocalImageSrc, toImageUrl } from "./imageAssets";
import { createExtensions } from "./extensions";
import { editorToMarkdown } from "./markdown";

const toUrl = (p: string) => `asset://mock${p}`;
const DOC = "/proj/专栏/2026-12-16 实测.md";

describe("decodeImageSrc", () => {
  it("把 markdown-it 编码的中文路径还原回原文", () => {
    expect(decodeImageSrc("%E5%9B%BE/TP4/01-cover.png")).toBe("图/TP4/01-cover.png");
  });

  it("没有 % 的路径原样返回", () => {
    expect(decodeImageSrc("图/a.png")).toBe("图/a.png");
  });

  it("不合法编码（裸 100%.png）不抛错、原样返回", () => {
    expect(decodeImageSrc("100%.png")).toBe("100%.png");
  });
});

describe("isLocalImageSrc", () => {
  it("外链 / data: / asset: / // 不算本地路径", () => {
    for (const s of [
      "https://e.com/a.png",
      "HTTP://e.com/a.png",
      "data:image/png;base64,xx",
      "asset://localhost/a.png",
      "//cdn.e.com/a.png",
    ]) {
      expect(isLocalImageSrc(s)).toBe(false);
    }
  });

  it("相对路径 / 绝对路径算本地", () => {
    expect(isLocalImageSrc("图/a.png")).toBe(true);
    expect(isLocalImageSrc("../a.png")).toBe(true);
    expect(isLocalImageSrc("/Users/me/a.png")).toBe(true);
    expect(isLocalImageSrc("")).toBe(false);
  });
});

describe("toImageUrl", () => {
  it("相对路径相对【当前文档所在目录】解析", () => {
    expect(toImageUrl("图/TP4/01.png", DOC, toUrl)).toBe("asset://mock/proj/专栏/图/TP4/01.png");
  });

  it("../ 能往上一级走", () => {
    expect(toImageUrl("../x/a.png", DOC, toUrl)).toBe("asset://mock/proj/x/a.png");
  });

  it("中文被 percent-encode 过也能解析（markdown-it 干的）", () => {
    expect(toImageUrl("%E5%9B%BE/a.png", DOC, toUrl)).toBe("asset://mock/proj/专栏/图/a.png");
  });

  it("/ 开头当绝对文件路径", () => {
    expect(toImageUrl("/Users/me/a.png", DOC, toUrl)).toBe("asset://mock/Users/me/a.png");
  });

  it("外链 / data: 原样返回", () => {
    const ext = "https://e.com/a.png";
    expect(toImageUrl(ext, DOC, toUrl)).toBe(ext);
    const data = "data:image/png;base64,xx";
    expect(toImageUrl(data, DOC, toUrl)).toBe(data);
  });

  it("没有文档路径（草稿）时原样返回", () => {
    expect(toImageUrl("图/a.png", null, toUrl)).toBe("图/a.png");
  });

  it("file:// 转成 asset URL", () => {
    expect(toImageUrl("file:///Users/me/a.png", DOC, toUrl)).toBe("asset://mock/Users/me/a.png");
  });
});

describe("编辑器里的图片（集成）", () => {
  beforeEach(() => {
    (window as any).__TAURI_INTERNALS__ = {
      convertFileSrc: (p: string) => `asset://mock${p}`,
    };
  });

  function makeEditor(docPath: string) {
    return new Editor({
      element: document.createElement("div"),
      extensions: createExtensions({ docPath: () => docPath }),
      content: "",
    });
  }

  it("渲染到 DOM 时 src 已解析成 asset://（这就是图不显示的修复）", () => {
    const ed = makeEditor(DOC);
    ed.commands.setContent("![封面](图/TP4/01.png)", { emitUpdate: false });
    expect(ed.getHTML()).toContain('src="asset://mock/proj/专栏/图/TP4/01.png"');
    ed.destroy();
  });

  it("保存回去仍是原文相对路径，且中文不被 encode（不污染用户文件）", () => {
    const ed = makeEditor(DOC);
    ed.commands.setContent("![封面](图/TP4/01.png)", { emitUpdate: false });
    const md = editorToMarkdown(ed);
    expect(md).toContain("![封面](图/TP4/01.png)");
    expect(md).not.toContain("asset://");
    expect(md).not.toContain("%E5%9B%BE");
    ed.destroy();
  });

  it("外链图片不动", () => {
    const ed = makeEditor(DOC);
    ed.commands.setContent("![x](https://e.com/a.png)", { emitUpdate: false });
    expect(ed.getHTML()).toContain('src="https://e.com/a.png"');
    ed.destroy();
  });

  it("图片块和紧跟的段落之间保留空行（否则下次解析图变内联图）", () => {
    const ed = makeEditor(DOC);
    ed.commands.setContent("![封面](图/a.png)\n\n正文一段。", { emitUpdate: false });
    expect(editorToMarkdown(ed)).toBe("![封面](图/a.png)\n\n正文一段。");
    ed.destroy();
  });
});
