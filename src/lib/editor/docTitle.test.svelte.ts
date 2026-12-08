// resolveDocTitle / stripExtension / composeRenamePath 的行为测试
import { describe, expect, it } from "vitest";

import { composeRenamePath, resolveDocTitle, stripExtension } from "./docTitle";

describe("resolveDocTitle", () => {
  it("无 H1 → 回退到文件名", () => {
    expect(resolveDocTitle("正文第一段。", "笔记")).toBe("笔记");
  });

  it("正文自带 H1 → 返回 null（不显示默认标题行）", () => {
    expect(resolveDocTitle("# 我的标题\n\n正文", "笔记")).toBe(null);
  });

  it("前导空行之后才是 H1 → 仍算自带标题", () => {
    expect(resolveDocTitle("\n\n# 标题\n正文", "笔记")).toBe(null);
  });

  it("front matter 被跳过：无 title 字段 → 回退文件名", () => {
    const md = "---\nprivate: true\n---\n\n正文。";
    expect(resolveDocTitle(md, "笔记")).toBe("笔记");
  });

  it("front matter 的 title 字段优先于文件名", () => {
    const md = '---\ntitle: "定价策略 v2"\n---\n\n正文。';
    expect(resolveDocTitle(md, "笔记")).toBe("定价策略 v2");
  });

  it("front matter + 无引号 title 也认", () => {
    const md = "---\ntitle: 银杉\n---\n正文";
    expect(resolveDocTitle(md, "笔记")).toBe("银杉");
  });

  it("## 开头不算文档标题（那是 H2）→ 回退文件名", () => {
    expect(resolveDocTitle("## 小节标题\n正文", "笔记")).toBe("笔记");
  });

  it("#无空格 不是合法 Markdown 标题 → 回退文件名", () => {
    expect(resolveDocTitle("#标签正文", "笔记")).toBe("笔记");
  });

  it("空内容 → 回退文件名（新建文档显示默认标题）", () => {
    expect(resolveDocTitle("", "未命名")).toBe("未命名");
  });

  it("H1 行尾空格容忍", () => {
    expect(resolveDocTitle("# 标题   \n正文", "笔记")).toBe(null);
  });
});

describe("stripExtension", () => {
  it("去掉最后一个扩展名", () => {
    expect(stripExtension("笔记.md")).toBe("笔记");
    expect(stripExtension("v1.2 发布说明.md")).toBe("v1.2 发布说明");
    expect(stripExtension("无扩展名")).toBe("无扩展名");
  });
});

describe("composeRenamePath", () => {
  it("保留原扩展名，替换文件名", () => {
    expect(composeRenamePath("/a/b/未命名.md", "会议纪要")).toBe("/a/b/会议纪要.md");
  });

  it("无扩展名的文件不加扩展名", () => {
    expect(composeRenamePath("/a/b/README", "README v2")).toBe("/a/b/README v2");
  });

  it("文件名里带点的，只去最后一个扩展名", () => {
    expect(composeRenamePath("/a/b/v1.2 说明.md", "v1.3 说明")).toBe("/a/b/v1.3 说明.md");
  });

  it("空标题 / 含 / 或 : → 返回 null（调用方当取消处理）", () => {
    expect(composeRenamePath("/a/b/旧.md", "")).toBe(null);
    expect(composeRenamePath("/a/b/旧.md", "  ")).toBe(null);
    expect(composeRenamePath("/a/b/旧.md", "a/b")).toBe(null);
    expect(composeRenamePath("/a/b/旧.md", "a:b")).toBe(null);
  });

  it("首尾空格被 trim", () => {
    expect(composeRenamePath("/a/b/旧.md", " 新标题 ")).toBe("/a/b/新标题.md");
  });
});
