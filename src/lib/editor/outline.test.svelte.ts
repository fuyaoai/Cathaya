// 大纲提取 / 跳转定位的回归测试。
//
// 钉住的失败方式（都是「面板显示了不存在的东西」或「跳错地方」）：
//   1. 代码围栏里的 `# 注释` 被当成标题
//   2. `#tag` 被当成标题
//   3. `## 标题 ##` 的闭合 `#` 漏进显示文字
//   4. H4–H6 混进来（面板只该有 H1–H3）
//   5. 行号错位（源码行 vs 提取结果的对应关系）
//   6. 源码标题顺序和编辑器文档里的标题顺序不一致 → 点了跳到别的标题上
//
// 注：文件名必须是 *.test.svelte.ts，vitest.config.ts 的 include 只认这个后缀。

import { it, expect } from "vitest";
import { Editor } from "@tiptap/core";

import { createExtensions } from "./extensions";
import { markdownToEditor } from "./markdown";
import { extractOutline, headingJumpPositions } from "./outline";

it("提取 H1–H3 中文标题，并给出 1-based 源码行号", () => {
  const md = ["# 一级", "", "正文", "", "## 二级", "", "### 三级"].join("\n");
  expect(extractOutline(md)).toEqual([
    { level: 1, text: "一级", line: 1 },
    { level: 2, text: "二级", line: 5 },
    { level: 3, text: "三级", line: 7 },
  ]);
});

it("跳过 fenced code block 里的 # 注释（``` 与 ~~~）", () => {
  const md = [
    "# 真标题",
    "",
    "```bash",
    "# 这是注释",
    "## 这也是注释",
    "```",
    "",
    "~~~",
    "# 波浪号围栏里的注释",
    "~~~",
    "",
    "## 围栏之后的标题",
  ].join("\n");

  const out = extractOutline(md);
  expect(out.map((e) => e.text)).toEqual(["真标题", "围栏之后的标题"]);
  expect(out[1].line).toBe(12);
});

it("更长的围栏不会被短围栏提前关闭", () => {
  const md = ["````", "```", "# 仍在围栏里", "````", "# 围栏外"].join("\n");
  expect(extractOutline(md).map((e) => e.text)).toEqual(["围栏外"]);
});

it("忽略 #tag（# 后没有空白）", () => {
  const md = ["# 真标题", "", "#tag 不是标题", "正文 #tag"].join("\n");
  expect(extractOutline(md)).toEqual([{ level: 1, text: "真标题", line: 1 }]);
});

it("ATX 闭合的 # 不进显示文字", () => {
  const md = ["## 标题 ##", "### 三级 ###", "## 半闭合##"].join("\n");
  expect(extractOutline(md).map((e) => e.text)).toEqual(["标题", "三级", "半闭合##"]);
});

it("忽略 H4–H6", () => {
  const md = ["# 一", "#### 四", "##### 五", "###### 六", "## 二"].join("\n");
  expect(extractOutline(md).map((e) => e.level)).toEqual([1, 2]);
});

it("空文档与没有标题的文档都返回空数组", () => {
  expect(extractOutline("")).toEqual([]);
  expect(extractOutline("只有正文\n没有标题\n")).toEqual([]);
  // 只有闭合记号的 `## ##` 也是空标题，不算
  expect(extractOutline("## ##")).toEqual([]);
});

it("行内 markdown 记号净化成纯文字（和编辑器里的标题文字对齐）", () => {
  const md = ["## **粗体** 与 `代码`", "## [链接文字](https://example.com)", "## ![图](a.png) 后缀"].join(
    "\n",
  );
  expect(extractOutline(md).map((e) => e.text)).toEqual([
    "粗体 与 代码",
    "链接文字",
    "图 后缀",
  ]);
});

it("字面 * ~ _ 与括号型 URL 不被误剥（显示文字与编辑器 textContent 对齐）", () => {
  const md = [
    "## 打开 ~/Library 目录",
    "## 关于 * 的用法",
    "## _斜体_ 与 __粗体__",
    "## 使用 `a*b` 函数",
    "## [链接](https://x.com/(y)) 说明",
  ].join("\n");
  expect(extractOutline(md).map((e) => e.text)).toEqual([
    "打开 ~/Library 目录",
    "关于 * 的用法",
    "斜体 与 粗体",
    "使用 a*b 函数",
    "链接 说明",
  ]);
});

it("headingJumpPositions 与 extractOutline 逐个对齐（点哪个跳哪个）", () => {
  const md = [
    "# 开头",
    "",
    "```",
    "# 代码里的注释",
    "```",
    "",
    "## **重点** 段落",
    "",
    "### 细节",
    "",
    "#### 太深了不算",
  ].join("\n");

  const el = document.createElement("div");
  document.body.appendChild(el);
  const editor = new Editor({ element: el, extensions: createExtensions() });
  markdownToEditor(editor, md);

  const entries = extractOutline(md);
  const heads = headingJumpPositions(editor.state.doc);

  expect(heads.map((h) => h.level)).toEqual(entries.map((e) => e.level));
  expect(heads.map((h) => h.text)).toEqual(entries.map((e) => e.text));

  // 位置必须真的落在对应标题节点上（不只是「数量对」）
  heads.forEach((h, i) => {
    const node = editor.state.doc.nodeAt(h.pos);
    expect(node?.type.name).toBe("heading");
    expect(node?.attrs.level).toBe(entries[i].level);
    expect(node?.textContent).toBe(entries[i].text);
  });

  editor.destroy();
  el.remove();
});