<!--
  InlineInput.svelte
  就地命名输入框。重命名 / 新建文件 / 新建文件夹全都用它。

  为什么不用浏览器 prompt()：
    1. 它是模态的，会冻住整个窗口，和 macOS 原生 app 的手感完全不一样
    2. 长得像网页弹窗，一眼就露馅"这是个套壳"
    3. 没法做"默认只选中文件名、不选扩展名"这种细节
  PRD §3.1.3-A ④ 明确禁止用 prompt()/confirm() 做命名交互。

  行为抄访达：
    - 自动聚焦
    - 默认选中「不含扩展名」的部分（selectStem），改名时不用手动躲开 .md
    - Enter 提交，Esc 取消，失焦 = 提交（访达就是这样）
    - `/` 和 `:` 直接拦掉，不等提交才报错
-->
<script lang="ts">
  import { untrack } from "svelte";

  let {
    initialValue = "",
    selectStem = true,
    placeholder = "",
    onCommit,
    onCancel,
  }: {
    initialValue?: string;
    selectStem?: boolean;
    placeholder?: string;
    onCommit: (value: string) => void;
    onCancel: () => void;
  } = $props();

  // untrack 是在明确表态：这两处只要「刚挂载那一刻」的值，不要跟着 prop 变。
  // 否则父组件一重渲染，输入框里已经打的字和光标位置就被冲掉了。
  const initial = untrack(() => initialValue);

  let value = $state(initial);
  let error = $state<string | null>(null);
  let el = $state<HTMLInputElement | null>(null);
  // 提交和失焦可能连着触发两次，用它保证只走一次
  let settled = false;

  // macOS 文件名里 `/` 是路径分隔符，`:` 在访达里也被当分隔符处理
  const ILLEGAL = /[/:\u0000]/;

  $effect(() => {
    if (!el) return;
    el.focus();
    if (selectStem) {
      const dot = initial.lastIndexOf(".");
      // dot > 0 排除掉 ".gitignore" 这种以点开头的，那种整个都是名字
      if (dot > 0) el.setSelectionRange(0, dot);
      else el.select();
    } else {
      el.select();
    }
  });

  function commit() {
    if (settled) return;
    const v = value.trim();
    if (!v) {
      cancel();
      return;
    }
    if (v === initial) {
      cancel();
      return;
    }
    if (ILLEGAL.test(v)) {
      error = "名字里不能有 / 或 :";
      return;
    }
    settled = true;
    onCommit(v);
  }

  function cancel() {
    if (settled) return;
    settled = true;
    onCancel();
  }

  function handleKeydown(e: KeyboardEvent) {
    // 别让 ⌘W / ⌘T 之类的全局快捷键在打字的时候触发
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      commit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    }
  }

  function handleInput() {
    error = ILLEGAL.test(value) ? "名字里不能有 / 或 :" : null;
  }
</script>

<span class="inline-input-wrap">
  <input
    bind:this={el}
    bind:value
    class="inline-input"
    class:invalid={!!error}
    {placeholder}
    spellcheck="false"
    autocomplete="off"
    onkeydown={handleKeydown}
    oninput={handleInput}
    onblur={commit}
    onclick={(e) => e.stopPropagation()}
    ondblclick={(e) => e.stopPropagation()}
    oncontextmenu={(e) => e.stopPropagation()}
  />
  {#if error}
    <span class="inline-error" role="alert">{error}</span>
  {/if}
</span>

<style>
  .inline-input-wrap {
    display: flex;
    flex: 1;
    min-width: 0;
    align-items: center;
    gap: 0.4rem;
  }

  .inline-input {
    flex: 1;
    min-width: 0;
    font: inherit;
    font-size: var(--cathaya-fs-13);
    padding: 1px 4px;
    color: var(--cathaya-fg);
    background: var(--cathaya-bg);
    border: 1px solid var(--cathaya-accent);
    border-radius: 3px;
    outline: none;
  }

  .inline-input.invalid {
    border-color: var(--cathaya-danger);
  }

  .inline-error {
    flex-shrink: 0;
    font-size: var(--cathaya-fs-11);
    color: var(--cathaya-danger);
    white-space: nowrap;
  }
</style>
