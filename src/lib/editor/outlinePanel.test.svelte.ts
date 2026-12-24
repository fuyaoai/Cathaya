// 大纲面板的点击跳转回归测试。
//
// 钉住的失败方式：
//   1. 点了第 n 项却滚到别的标题（位置对错位）
//   2. 跳转顺手改了文档/选区（置脏、光标被抢走）
//   3. 没有编辑器实例时点一下抛异常
//
// jsdom 没有布局，scrollIntoView 不存在也不滚动——所以这里替它装一个探针，
// 断言「被滚的元素就是被点的那个标题」（DoD 要的「目标位置与点击标题一致」）。

import { it, expect, afterEach, vi } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import { Editor } from "@tiptap/core";

import OutlinePanel from "./OutlinePanel.svelte";
import { setActiveEditor } from "./activeEditor.svelte";
import { createExtensions } from "./extensions";
import { markdownToEditor } from "./markdown";

const MD = ["# 开头", "", "正文", "", "## 二级标题", "", "更多正文", "", "### 三级标题"].join(
  "\n",
);

let editor: Editor | null = null;
let mounted: { app: ReturnType<typeof mount>; target: HTMLElement } | null = null;
const scrolled: { el: Element; arg: unknown }[] = [];

const originalScrollIntoView = Element.prototype.scrollIntoView;

function stubScroll() {
  scrolled.length = 0;
  Element.prototype.scrollIntoView = function (arg?: unknown) {
    scrolled.push({ el: this as Element, arg });
  };
}

function makeEditor(markdown: string): Editor {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const ed = new Editor({ element: el, extensions: createExtensions() });
  markdownToEditor(ed, markdown);
  setActiveEditor(ed);
  return ed;
}

function renderPanel(markdown: string) {
  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(OutlinePanel, { target, props: { markdown, onClose: () => {} } });
  flushSync();
  mounted = { app, target };
  return target;
}

afterEach(() => {
  if (mounted) {
    unmount(mounted.app);
    mounted.target.remove();
    mounted = null;
  }
  if (editor) {
    editor.destroy();
    editor = null;
  }
  setActiveEditor(null);
  Element.prototype.scrollIntoView = originalScrollIntoView;
});

it("面板列出 H1–H3，点第 n 项滚到第 n 个标题，且不动文档与选区", () => {
  stubScroll();
  editor = makeEditor(MD);
  const htmlBefore = editor.getHTML();
  const fromBefore = editor.state.selection.from;

  const target = renderPanel(MD);
  const buttons = [...target.querySelectorAll(".outline-link")] as HTMLButtonElement[];
  expect(buttons.map((b) => b.textContent?.trim())).toEqual(["开头", "二级标题", "三级标题"]);
  expect(target.querySelectorAll(".level-1 .outline-link")).toHaveLength(1);
  expect(target.querySelectorAll(".level-2 .outline-link")).toHaveLength(1);
  expect(target.querySelectorAll(".level-3 .outline-link")).toHaveLength(1);

  buttons[1].click();
  flushSync();

  expect(scrolled).toHaveLength(1);
  expect(scrolled[0].el.tagName).toBe("H2");
  expect(scrolled[0].el.textContent).toBe("二级标题");
  expect(scrolled[0].arg).toMatchObject({ block: "start" });

  // 跳转只滚动：文档没变、选区没动（没置脏、没抢光标）
  expect(editor.getHTML()).toBe(htmlBefore);
  expect(editor.state.selection.from).toBe(fromBefore);
});

it("点第一项和第三项分别落到 H1 / H3", () => {
  stubScroll();
  editor = makeEditor(MD);
  const target = renderPanel(MD);
  const buttons = [...target.querySelectorAll(".outline-link")] as HTMLButtonElement[];

  buttons[0].click();
  buttons[2].click();
  flushSync();

  expect(scrolled.map((s) => s.el.tagName)).toEqual(["H1", "H3"]);
  expect(scrolled.map((s) => s.el.textContent)).toEqual(["开头", "三级标题"]);
});

it("没有编辑器实例时点击不抛异常、也不滚", () => {
  stubScroll();
  setActiveEditor(null);
  const target = renderPanel(MD);
  const first = target.querySelector(".outline-link") as HTMLButtonElement;

  expect(() => {
    first.click();
    flushSync();
  }).not.toThrow();
  expect(scrolled).toHaveLength(0);
});

it("没有标题时显示空状态", () => {
  stubScroll();
  editor = makeEditor("只有正文\n");
  const target = renderPanel("只有正文\n");

  expect(target.querySelectorAll(".outline-link")).toHaveLength(0);
  expect(target.querySelector(".outline-empty")?.textContent).toBe("还没有标题");
});

it("标题里的行内记号不显示成源码", () => {
  stubScroll();
  const md = "## **粗体** 与 `代码`";
  editor = makeEditor(md);
  const target = renderPanel(md);

  const link = target.querySelector(".outline-link") as HTMLButtonElement;
  expect(link.textContent?.trim()).toBe("粗体 与 代码");
});

it("标题含字面 ~ / * / _斜体_ / 行内代码 * / 括号 URL 时仍能跳转", () => {
  stubScroll();
  const md = [
    "# 开头",
    "",
    "## 打开 ~/Library 目录",
    "",
    "## 关于 * 的用法",
    "",
    "## _斜体_ 与 `a*b`",
    "",
    "## [链接](https://x.com/(y)) 说明",
  ].join("\n");
  editor = makeEditor(md);
  const target = renderPanel(md);
  const buttons = [...target.querySelectorAll(".outline-link")] as HTMLButtonElement[];

  // 显示文字必须和编辑器里的标题一致（不再被剥成失真文字）
  expect(buttons.map((b) => b.textContent?.trim())).toEqual([
    "开头",
    "打开 ~/Library 目录",
    "关于 * 的用法",
    "斜体 与 a*b",
    "链接 说明",
  ]);

  // 逐个点，必须都滚到对应标题（修复前这里静默不跳）
  buttons.forEach((b) => b.click());
  flushSync();
  expect(scrolled.map((s) => s.el.tagName)).toEqual(["H1", "H2", "H2", "H2", "H2"]);
  expect(scrolled.map((s) => s.el.textContent)).toEqual([
    "开头",
    "打开 ~/Library 目录",
    "关于 * 的用法",
    "斜体 与 a*b",
    "链接 说明",
  ]);
});

it("setext 标题在前（两边序列错位）时，点第 2 项落到「二级 B」而非「二级 A」", () => {
  stubScroll();
  // outline 不识别 setext，编辑器识别 → 面板少一项，index 与文档错位
  const md = ["Setext 大标题", "==========", "", "## 二级 A", "", "## 二级 B"].join("\n");
  editor = makeEditor(md);
  const target = renderPanel(md);
  const buttons = [...target.querySelectorAll(".outline-link")] as HTMLButtonElement[];
  expect(buttons.map((b) => b.textContent?.trim())).toEqual(["二级 A", "二级 B"]);

  buttons[1].click();
  flushSync();
  expect(scrolled.map((s) => s.el.textContent)).toEqual(["二级 B"]);
});

it("引用块内标题在前（两边序列错位）时，点「正文标题」落到正文 H1", () => {
  stubScroll();
  // outline 不算 `> #`，编辑器算 → 面板少一项，index 与文档错位
  const md = ["> # 引用内标题", "", "# 正文标题", "", "## 二级"].join("\n");
  editor = makeEditor(md);
  const target = renderPanel(md);
  const buttons = [...target.querySelectorAll(".outline-link")] as HTMLButtonElement[];
  expect(buttons.map((b) => b.textContent?.trim())).toEqual(["正文标题", "二级"]);

  buttons[0].click();
  flushSync();
  expect(scrolled.map((s) => s.el.tagName)).toEqual(["H1"]);
  expect(scrolled.map((s) => s.el.textContent)).toEqual(["正文标题"]);
});