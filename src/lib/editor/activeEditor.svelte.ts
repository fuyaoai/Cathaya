// 当前活跃的 Tiptap 编辑器实例。
//
// 为什么需要这个：编辑器实例住在 TiptapEditor.svelte 内部，但页面内搜索的
// 输入框（DocSearch.svelte）是**编辑器外面**的一个悬浮条，它得能拿到实例
// 才能派发搜索用的 transaction。
//
// 为什么不用 props 一层层传：TiptapEditor 是条件渲染的（HTML/PDF 文件时
// 根本不存在），搜索条要能自己判断"现在到底有没有编辑器"。放一个模块级
// $state 是最直接的表达。
//
// 生命周期：TiptapEditor onMount 时 set，onDestroy / 重建前 clear。
// 换文件、大文档模式重建编辑器都会走这两步，所以这里的值不会指向已销毁的实例。

import type { Editor } from "@tiptap/core";

export const activeEditor = $state<{ editor: Editor | null }>({ editor: null });

export function setActiveEditor(editor: Editor | null): void {
  activeEditor.editor = editor;
}
