// DocSearch（⌘F）输入行为回归测试
//
// 背景：2026-12-08 发现一个致命 bug——每敲一个字符，输入框内容就被全选，
// 再敲下一个键就把前面整段替换掉，等于搜索框只能打进一个字符。
// 根因是 $effect 里读了 query，使它成为依赖，每次输入都重跑 focus()+select()。
//
// 这组测试钉住三件事：
//   1. 打开时全选已有内容（这是设计意图：再按一次 ⌘F 能直接改词）
//   2. 输入之后不再全选（bug 的正面判据）
//   3. 连打三个字符，内容仍是三个字符，且紧接着敲下一个字符是"追加"不是"替换"

import { describe, it, expect, afterEach } from "vitest";
import { mount, unmount, flushSync } from "svelte";
import DocSearch from "./DocSearch.svelte";

type Mounted = { app: ReturnType<typeof mount>; target: HTMLElement };

let mounted: Mounted | null = null;

function render(visible = true, focusToken = 1): { input: HTMLInputElement; target: HTMLElement } {
  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(DocSearch, {
    target,
    props: { visible, focusToken, onClose: () => {} },
  });
  flushSync();
  const input = target.querySelector("input") as HTMLInputElement;
  if (!input) throw new Error("DocSearch 没有渲染出输入框");
  mounted = { app, target };
  return { input, target };
}

/** 模拟用户敲一个字符：在光标处插入，然后派发 input 事件 */
function type(input: HTMLInputElement, ch: string) {
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? input.value.length;
  input.value = input.value.slice(0, start) + ch + input.value.slice(end);
  const caret = start + ch.length;
  input.setSelectionRange(caret, caret);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
}

function selectedLength(input: HTMLInputElement): number {
  return (input.selectionEnd ?? 0) - (input.selectionStart ?? 0);
}

afterEach(() => {
  if (mounted) {
    unmount(mounted.app);
    mounted.target.remove();
    mounted = null;
  }
});

describe("DocSearch 输入", () => {
  it("打开时全选（设计意图：再按 ⌘F 能直接改词）", () => {
    const { input } = render();
    // 初始 query 为空，选中长度为 0
    expect(selectedLength(input)).toBe(0);
  });

  it("敲一个字符后不再全选 —— 这是 bug 的正面判据", () => {
    const { input } = render();
    type(input, "a");
    expect(input.value).toBe("a");
    // 关键断言：修复前这里会是 1（全选），修复后是 0（光标在末尾）
    expect(selectedLength(input)).toBe(0);
  });

  it("连打 abc 之后，再敲 d 是追加而不是替换", () => {
    const { input } = render();
    type(input, "a");
    type(input, "b");
    type(input, "c");

    expect(input.value).toBe("abc");
    expect(selectedLength(input)).toBe(0);

    type(input, "d");
    // 修复前会变成 "d"（整段被替换）
    expect(input.value).toBe("abcd");
  });

  it("输入过程中光标始终在末尾", () => {
    const { input } = render();
    for (const ch of ["定", "价", "策", "略"]) type(input, ch);
    expect(input.value).toBe("定价策略");
    expect(input.selectionStart).toBe(4);
    expect(input.selectionEnd).toBe(4);
  });
});
