// 全局键盘快捷键（从 App.svelte 抽出）。
//
// 为什么抽出来：每加一个命令都要同时改「快捷键处理」和「命令面板」两处，
// App.svelte 因此越长越胖。收拢到这里之后，快捷键的完整清单就是这一个
// 函数的分支列表，一目了然。
//
// 约定：处理完的分支一律 preventDefault + return；没处理的分支原样放行。
import { settings, setSetting, stepFontScale } from "./stores/settings.svelte";
import { tabs, activateTab, reopenClosedTab } from "./stores/tabs.svelte";
import { setZen, toggleZen, zen } from "./stores/zen.svelte";
import { showToast } from "./stores/toast.svelte";

export type ShortcutActions = {
  /** 设置面板当前是否开着 */
  settingsOpen(): boolean;
  setSettingsOpen(open: boolean): void;
  showSettings(): void;
  showQuickOpen(): void;
  showCommandPalette(): void;
  /** 有没有任何浮层开着（⌘P / ⌘⇧P / 设置 / 导出）——Zen 的 Esc 退出要让位给它们 */
  anyOverlayOpen(): boolean;
  toggleSidebar(): void;
  newFile(): void;
  pickOpenFile(): void;
  pickOpenFolder(): void;
  save(): void;
  /** ⌘F 页面内查找（仅 Markdown 有效，拒绝逻辑在 App 里） */
  findInDoc(): void;
  /** ⌘/ 切换当前 Markdown 标签的源码模式（wysiwyg ⇄ source）；HTML/PDF/欢迎页由实现方挡 */
  toggleView(): void;
  newTab(): void;
  /** 关掉当前标签；单文件模式下关完补一个空白标签（详见 App.svelte 的实现） */
  closeActiveTab(): void;
};

export function onGlobalKeydown(e: KeyboardEvent, a: ShortcutActions): void {
  const cmd = e.metaKey || e.ctrlKey;

  // ⌘, 设置（macOS 通用约定）
  if (cmd && e.key === ",") {
    e.preventDefault();
    if (a.settingsOpen()) a.setSettingsOpen(false);
    else a.showSettings();
    return;
  }

  // 设置面板开着时，别让其他全局快捷键继续生效。
  // 面板自己也 stopPropagation 了，但那只挡得住焦点在面板里的情况；
  // 面板刚打开、焦点还在 body 上时事件是直接到 window 的，所以这里再兜一层。
  if (a.settingsOpen()) {
    if (e.key === "Escape") a.setSettingsOpen(false);
    return;
  }

  // ===== 沉浸模式（Zen）=====

  // Esc 退出。浮层开着时它们自己拦 Esc（输入框里 stopPropagation），走不到这里；
  // 设置面板被上面的分支拦掉了。这里只兜"纯沉浸、没浮层"的情况。
  if (zen.active && e.key === "Escape" && !a.anyOverlayOpen()) {
    e.preventDefault();
    setZen(false);
    return;
  }

  // ⌘. 退出沉浸（PRD 拍板的兜底退出键）。不在沉浸时按了也不做事。
  if (cmd && e.key === ".") {
    if (zen.active) {
      e.preventDefault();
      setZen(false);
    }
    return;
  }

  // ⌘⇧Z 进出沉浸。
  // ⌘⇧Z 同时是标准的「重做」键：焦点在编辑器里时让位给 Tiptap 的 redo，
  // 不抢——从侧边栏/标签栏/空白处按才是切换沉浸。第一次进入给一句提示，
  // 不然界面全收起来之后用户找不到回来的路。
  if (cmd && e.shiftKey && (e.key === "Z" || e.key === "z")) {
    const target = e.target as HTMLElement | null;
    const inEditor = !!target?.closest?.(".ProseMirror");
    if (!inEditor) {
      e.preventDefault();
      toggleZen();
      if (zen.active) showToast("已进入沉浸模式：Esc 或 ⌘. 退出");
    }
    return;
  }

  // ⌘P 快速打开
  if (cmd && e.key === "p" && !e.shiftKey) {
    e.preventDefault();
    a.showQuickOpen();
    return;
  }

  // ⌘⇧P 命令面板
  if (cmd && e.shiftKey && (e.key === "P" || e.key === "p")) {
    e.preventDefault();
    a.showCommandPalette();
    return;
  }

  // ⌘T 新标签（单文件模式下没有"多个标签"这回事，直接不响应）
  if (cmd && e.key === "t" && !e.shiftKey) {
    e.preventDefault();
    if (settings.useTabs) a.newTab();
    return;
  }

  // ⌘⇧T 重开最近关闭的标签。
  // 跟 ⌘T 不同，这里**不**按 settings.useTabs 挡：单文件模式下重开是"把唯一
  // 那个标签切回该文件"（reopenClosedTab 走 openFileInTab 的同一条路），
  // 不是新建第二个标签。没有可重开的就静默不动。
  if (cmd && e.shiftKey && (e.key === "T" || e.key === "t")) {
    e.preventDefault();
    void reopenClosedTab();
    return;
  }

  // ⌘W 关闭当前标签。
  // 单文件模式下没有别的标签可以退回去，关掉就会变成"没有任何标签"这种
  // 死状态——所以 closeActiveTab 的实现里关完会立刻补一个空白标签，
  // 语义变成"关闭当前文件"（见 App.svelte）。
  if (cmd && e.key === "w" && !e.shiftKey) {
    e.preventDefault();
    a.closeActiveTab();
    return;
  }

  // ⌘N 新建文件（存到 settings.defaultSaveDir）
  if (cmd && e.key === "n" && !e.shiftKey) {
    e.preventDefault();
    void a.newFile();
    return;
  }

  // ⌘F 页面内查找。
  // 搜索条开着时再按一次不是关掉，而是重新聚焦+全选输入框
  // （macOS 的通用行为）——那个逻辑在 DocSearch 里。
  if (cmd && e.key === "f" && !e.shiftKey) {
    e.preventDefault();
    a.findInDoc();
    return;
  }

  // ⌘O 打开文件。
  // 顶栏没有「打开」按钮（访达双击就能开），但快捷键留着——
  // 键盘用户的肌肉记忆不该被 UI 精简顺手砍掉。
  if (cmd && e.key === "o" && !e.shiftKey) {
    e.preventDefault();
    void a.pickOpenFile();
    return;
  }

  // ⌘⇧O 加文件夹
  if (cmd && e.shiftKey && (e.key === "O" || e.key === "o")) {
    e.preventDefault();
    void a.pickOpenFolder();
    return;
  }

  // ⌘S 保存
  if (cmd && e.key === "s" && !e.shiftKey) {
    e.preventDefault();
    a.save();
    return;
  }

  // ⌘\ 折叠侧边栏
  if (cmd && e.key === "\\") {
    e.preventDefault();
    a.toggleSidebar();
    return;
  }

  // ⌘/ 切换源码模式（PRD §3.1.2）。HTML/PDF/欢迎页不响应——
  // 判定在 tabs 的 toggleActiveTabView 里（canUseSourceMode）。
  // 不卡 shiftKey：有些键盘布局的 / 要按 shift，而 shift+/ 在 US 布局上是 ?（不会命中）。
  if (cmd && e.key === "/") {
    e.preventDefault();
    a.toggleView();
    return;
  }

  // ⌘+ / ⌘- / ⌘0 字号三档缩放。
  // 字号设置本来只藏在设置面板的三格按钮里，阅读时想立刻放大要 ⌘, → 点 → Esc。
  // ⌘= 和 ⌘⇧= 的键值分别是 "=" 和 "+"，两个都认；⌘0 回中号（macOS 通用约定）。
  if (cmd && (e.key === "=" || e.key === "+")) {
    e.preventDefault();
    setSetting("fontScale", stepFontScale(settings.fontScale, 1));
    return;
  }
  if (cmd && e.key === "-") {
    e.preventDefault();
    setSetting("fontScale", stepFontScale(settings.fontScale, -1));
    return;
  }
  if (cmd && e.key === "0") {
    e.preventDefault();
    setSetting("fontScale", "medium");
    return;
  }

  // ⌘1-9 切标签
  if (cmd && /^[1-9]$/.test(e.key)) {
    e.preventDefault();
    if (!settings.useTabs) return;
    const idx = parseInt(e.key, 10) - 1;
    if (idx < tabs.list.length) {
      void activateTab(tabs.list[idx].id);
    }
    return;
  }
}
