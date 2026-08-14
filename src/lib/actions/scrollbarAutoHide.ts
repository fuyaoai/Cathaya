/**
 * Svelte action：滚动时才显示滚动条，停下后自动隐藏。
 *
 * 通用方案，不依赖 WebKit 伪元素：
 *   - 同时给滚动容器加 / 移掉 .scrolling 类
 *   - CSS 用 ::-webkit-scrollbar（WebKit）和 scrollbar-color（Firefox）同时声明
 *   - 默认 transparent → 看不见；.scrolling 时给颜色 → 显现
 *
 * @param delay 滚动停止后多久隐藏（ms），默认 600
 */
export function autoHideScrollbar(node: HTMLElement, delay = 600) {
  let timeout: ReturnType<typeof setTimeout> | null = null;

  function onScroll() {
    node.classList.add("scrolling");
    if (timeout) clearTimeout(timeout);
    timeout = setTimeout(() => {
      node.classList.remove("scrolling");
    }, delay);
  }

  node.addEventListener("scroll", onScroll, { passive: true });

  return {
    destroy() {
      node.removeEventListener("scroll", onScroll);
      if (timeout) clearTimeout(timeout);
    },
    update(newDelay: number) {
      delay = newDelay;
    },
  };
}
