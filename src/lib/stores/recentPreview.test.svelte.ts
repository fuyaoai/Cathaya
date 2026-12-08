// extractSnippet / formatMtime 的行为测试（纯函数，不碰 IPC）。
import { describe, expect, it } from "vitest";

import { extractSnippet, formatMtime } from "./recentPreview.svelte";

describe("extractSnippet", () => {
  it("去掉 front matter 和 H1，正文压缩成一行", () => {
    const md = `---
title: 定价策略
private: false
---

# 定价策略

第一段：**低价**进入，[链接](https://x.com) 保留文字。
第二段内容。`;
    expect(extractSnippet(md)).toBe(
      "第一段：低价进入，链接 保留文字。 第二段内容。",
    );
  });

  it("代码块整段去掉，行内代码留内容", () => {
    const md = "前文\n\n```js\nconst x = 1;\n```\n\n后文 `y` 结尾。";
    const s = extractSnippet(md);
    expect(s).toContain("前文");
    expect(s).toContain("后文 y 结尾");
    expect(s).not.toContain("const x");
  });

  it("空文件给空摘要", () => {
    expect(extractSnippet("")).toBe("");
  });
});

describe("formatMtime", () => {
  const now = new Date(2026, 9, 30, 18, 0); // 2026-10-30 18:00 周五

  it("今天的文件 → 今天HH:mm", () => {
    const t = new Date(2026, 9, 30, 15, 35).getTime();
    expect(formatMtime(t, now)).toBe("今天15:35");
  });

  it("昨天的文件 → 昨天HH:mm", () => {
    const t = new Date(2026, 9, 29, 12, 0).getTime();
    expect(formatMtime(t, now)).toBe("昨天12:00");
  });

  it("今年更早 → M月D日HH:mm", () => {
    const t = new Date(2026, 9, 20, 13, 24).getTime();
    expect(formatMtime(t, now)).toBe("10月20日13:24");
  });

  it("往年 → 带年份", () => {
    const t = new Date(2025, 11, 1, 9, 5).getTime();
    expect(formatMtime(t, now)).toBe("2025年12月1日09:05");
  });

  it("未知时间（0）返回空串", () => {
    expect(formatMtime(0, now)).toBe("");
  });
});
