// 导出 PDF 的纯函数测试：front matter 解析 + 模板构建

import { describe, expect, it } from "vitest";
import { parseFrontMatter, escapeHtml } from "./templates";
import { buildExportHtml } from "./exportPdf";

describe("parseFrontMatter", () => {
  it("解析 yaml 子集（key: value）", () => {
    const md =
      "---\ntemplate: document\ntitle: 关于 xxx 的通知\ndocNo: 国办发〔2026〕1号\n---\n正文内容";
    const { meta, body } = parseFrontMatter(md);
    expect(meta.template).toBe("document");
    expect(meta.title).toBe("关于 xxx 的通知");
    expect(meta.docNo).toBe("国办发〔2026〕1号");
    expect(body).toBe("正文内容");
  });

  it("没有 front matter 时返回原文", () => {
    const md = "# 标题\n正文";
    const { meta, body } = parseFrontMatter(md);
    expect(meta).toEqual({});
    expect(body).toBe(md);
  });
});

describe("escapeHtml", () => {
  it("转义特殊字符", () => {
    expect(escapeHtml("<a> & \"b\"")).toBe("&lt;a&gt; &amp; &quot;b&quot;");
  });
});

describe("buildExportHtml", () => {
  it("简单模板：markdown 渲染进 HTML", () => {
    const html = buildExportHtml("# 标题\n\n正文", "/x/a.md", "simple");
    expect(html).toContain("<h1>标题</h1>");
    expect(html).toContain("<p>正文</p>");
    expect(html).toContain("tpl-simple");
  });

  it("公文模板：front matter 生成红头 + 落款", () => {
    const md =
      "---\ntemplate: document\ntitle: 通知\ndocNo: 国办发〔2026〕1号\nauthor: 某某单位\ndate: 2026年8月14日\n---\n正文";
    const html = buildExportHtml(md, "/x/a.md", "document");
    expect(html).toContain("国办发〔2026〕1号");
    expect(html).toContain("doc-title");
    expect(html).toContain("某某单位");
    expect(html).toContain("2026年8月14日");
    expect(html).toContain("<p>正文</p>");
  });

  it("相对路径图片重写为 asset:// 协议", () => {
    const html = buildExportHtml(
      "![图](img/x.png)",
      "/proj/a.md",
      "simple",
      (p) => `asset://mock${p}`,
    );
    expect(html).toContain("asset://mock/proj/img/x.png");
  });

  it("未知模板 id 回退到第一个", () => {
    const html = buildExportHtml("正文", "/x/a.md", "不存在的模板");
    expect(html).toContain("tpl-simple");
  });
});
