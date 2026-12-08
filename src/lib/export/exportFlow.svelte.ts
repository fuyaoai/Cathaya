// 导出 PDF 的弹窗状态与流程（从 App.svelte 抽出）。
//
// 状态原本是 App.svelte 里的四个零散 $state，抽成模块级 store 之后
// App 只负责把按钮/命令接进来，流程细节都住在这里。
import { getEditorContent, currentFile } from "../stores/cathaya.svelte";
import { showToast } from "../stores/toast.svelte";

export const exportFlow = $state({
  /** 导出预览弹窗 */
  visible: false,
  /** 确认导出后交给 PrintView 的 HTML；非 null 时 PrintView 显示 */
  html: null as string | null,
  /** 弹窗预览用的 markdown 源（打开那一刻从编辑器取的最新值） */
  markdown: "",
  /** 当前文件路径（弹窗里解析 front matter / 展示用） */
  filePath: "",
});

/**
 * 打开导出预览弹窗。activePath 传当前标签的路径；
 * null / HTML / PDF 都会被拒绝（导出只对 Markdown 开放）。
 */
export function showExport(activePath: string | null | undefined): void {
  if (!activePath || /\.(html?|htm|pdf)$/i.test(activePath)) {
    showToast("导出 PDF 仅支持 Markdown 文件");
    return;
  }
  // 用编辑器最新内容（防抖窗口里的几键不丢），预览弹窗自己解析 front matter
  exportFlow.markdown = getEditorContent() ?? currentFile.content;
  exportFlow.filePath = currentFile.path ?? "";
  exportFlow.visible = true;
}

export function closeExportDialog(): void {
  exportFlow.visible = false;
}

/** 弹窗里点了「导出」：关弹窗，把 HTML 交给 PrintView 走系统打印 */
export function beginPrint(html: string): void {
  exportFlow.visible = false;
  exportFlow.html = html;
}

/** 打印面板关掉后的收尾提示 */
export function finishPrint(): void {
  exportFlow.html = null;
  showToast("导出流程已结束：如已在打印面板选择「存储为 PDF」，文件即保存成功");
}
