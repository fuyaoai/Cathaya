// Cathaya 多标签页状态
//
// 设计：
// - 标签数组按打开顺序排（不重排，仅切换激活）
// - 每个标签独立持有 path + dirty + view 状态
// - 当前激活标签 = activeTabId
// - 标签列表会持久化（session 恢复）：关掉重开还原上次打开的文件。
//   只存 path，不存内容；有未落盘改动的标签在关闭前会被 flush，所以恢复出来的都是已保存的。
//
// 单文件模式（settings.useTabs === false）：
//   不新增标签，永远复用同一个，点开新文件就地换掉。
//   语义是作者定的：**先自动保存，然后直接换，不弹确认**——因为已经有 1.5s
//   自动保存了，"未保存"这个状态本来就很短命，再弹窗只是打断。

import { invoke } from "@tauri-apps/api/core";
import { confirm as confirmDialog } from "@tauri-apps/plugin-dialog";
import { settings } from "./settings.svelte";
import { flushRecentOrder } from "./sidebar.svelte";
import { showToast } from "./toast.svelte";
import { canUseSourceMode, nextView, type ViewMode } from "../editor/sourceMode";

export type Tab = {
  id: string; // 唯一 ID
  path: string | null; // null = 还没落盘的草稿
  title: string; // 文件名或"未命名"
  dirty: boolean; // 有未保存改动
  /**
   * 草稿第一次落盘要存进哪个目录。
   *
   * 新建不再一上来就在磁盘上建「未命名 3.md」（那会留一堆垃圾文件），
   * 而是先开一个内存草稿；用户真的敲了字，才按这个目录落盘。
   */
  pendingDir?: string;
  /**
   * 视图模式：缺省 wysiwyg。`⌘/` 在 wysiwyg ⇄ source 间切（见 editor/sourceMode.ts）。
   * 不进持久化——恢复出来的标签一律 wysiwyg。
   */
  view?: ViewMode;
};

/**
 * 换文件之前用来把改动刷到磁盘的钩子。
 *
 * 为什么用注册回调而不是直接 import saveFile：
 *   cathaya.svelte.ts 已经 import 了本文件（它要读 tabs、调 setTabDirty），
 *   这里再 import 回去就是循环依赖。ES 模块的循环在这种场景下能不能跑
 *   取决于求值顺序，很脆。用一个钩子把方向掰直，只有一条依赖边。
 */
let flushSave: (() => Promise<void>) | null = null;

export function registerSaveFlusher(fn: () => Promise<void>): void {
  flushSave = fn;
}

/**
 * 把当前激活标签待保存的改动落盘。
 *
 * 这是「切走 / 关掉当前标签」之前唯一的一道防线，因为**编辑中的内容存在于
 * 编辑器里**（cathaya store 的 currentFile.dirty 只是防抖序列化的快照）。
 * activeId 一变，cathaya 的 $effect 就会 loadFile(新路径) 把 currentFile
 * 整个覆盖掉——不先落盘的话那份内容就真的没了（saveFile 会先强制编辑器
 * 序列化，见 registerSerializeFlusher），而 tab.dirty 还留着 true，
 * 小圆点会一直亮着骗人（背后已经没有内容）。
 */
async function flushActiveTab(): Promise<void> {
  const current = getActiveTab();
  if (current?.dirty && flushSave) {
    await flushSave();
  }
}

/**
 * `⌘/` 切换当前标签的视图（wysiwyg ⇄ source）。
 *
 * 切之前先 flush 落盘：编辑中的内容在编辑器里（Tiptap 或源码 textarea），
 * 换视图会把旧编辑器卸载、currentFile 被新编辑器重新灌——不落盘的话
 * 防抖窗口里的几键就随卸载丢了。
 *
 * HTML/PDF 是只读渲染器、没有源码态；欢迎页（既没 path 也没 pendingDir）
 * 也不是文档——这两种都不响应。
 */
export async function toggleActiveTabView(): Promise<void> {
  const tab = getActiveTab();
  if (!tab) return;
  if (!tab.path && !tab.pendingDir) return; // 欢迎页 / 空白标签
  if (!canUseSourceMode(tab.path)) return; // HTML / PDF

  await flushActiveTab();
  // flush 期间标签可能被关掉
  const fresh = getActiveTab();
  if (!fresh) return;
  fresh.view = nextView(fresh.view);
}


let _nextId = 1;
function genId(): string {
  return `tab-${Date.now()}-${_nextId++}`;
}

// 全局状态
export const tabs = $state<{
  list: Tab[];
  activeId: string | null;
}>({
  list: [],
  activeId: null,
});

// 当前激活标签（函数式获取）
export function getActiveTab(): Tab | null {
  return tabs.list.find((t) => t.id === tabs.activeId) || null;
}

// ===== 标签操作 =====

/**
 * 打开文件
 * - 单文件模式：复用唯一那个标签，先存盘再换
 * - 如果某个标签已是该文件 → 激活它
 * - 否则新建标签
 * - 如果当前标签是空白的 → 复用
 */
export async function openFileInTab(path: string): Promise<string> {
  // 切换文件 = 注意力转移的时刻，在这里统一应用「修改浮顶」的重排。
  // 必须在切换入口（点击/命令上下文）调，不能放在 loadFile 里——
  // loadFile 的同步前段跑在 initFileSync 的 effect 里，在那里读写
  // sidebar.recent 会把它变成 effect 依赖 → 无限重载循环。
  flushRecentOrder();

  // 0) 单文件模式：只有一个标签，就地换内容
  if (!settings.useTabs) {
    return switchSingleTabTo(path);
  }
  // 1) 已有？激活。
  //    和 activateTab 一样，切走前先把当前标签的未保存内容落盘——
  //    否则自动保存窗口里的最后几键会随 currentFile 被覆盖而悄悄丢失。
  const existing = tabs.list.find((t) => t.path === path);
  if (existing) {
    if (existing.id !== tabs.activeId) await flushActiveTab();
    tabs.activeId = existing.id;
    return existing.id;
  }
  // 2) 当前是空白标签？复用（空白标签没有可保存的内容，不用 flush）
  const current = getActiveTab();
  if (current && current.path === null && !current.dirty) {
    const name = path.split("/").pop() || path;
    current.path = path;
    current.title = name;
    return current.id;
  }
  // 3) 新建（当前标签可能带未保存改动，同样先落盘）
  await flushActiveTab();
  return newTab(path);
}

/**
 * 单文件模式下换文件：先把当前的改动刷进磁盘，再原地换 path。
 *
 * 顺序很重要——必须 await 保存完再改 path。
 * 如果先改 path，自动保存的定时器醒过来时读到的已经是新文件的路径，
 * 就会把旧文件的内容写进新文件里。
 */
async function switchSingleTabTo(path: string): Promise<string> {
  const name = path.split("/").pop() || path;
  let tab = getActiveTab();

  // 一个都没有（比如启动竞态）→ 建一个
  if (!tab) {
    if (tabs.list.length > 0) {
      tab = tabs.list[0];
      tabs.activeId = tab.id;
    } else {
      return newTab(path);
    }
  }

  if (tab.path === path) return tab.id;

  if (tab.dirty && flushSave) {
    await flushSave();
  }

  // 多标签模式下开过好几个、然后才关掉开关的情况：顺手收敛成一个
  if (tabs.list.length > 1) {
    tabs.list = [tab];
  }
  tab.path = path;
  tab.title = name;
  tab.dirty = false;
  tabs.activeId = tab.id;
  return tab.id;
}

/**
 * 单文件模式下「新建文档」：把唯一那个标签就地重置成空白草稿。
 *
 * 2026-12-15 修：之前单文件模式下**所有**「新建」入口都点不动。新建走的是
 * `newTab(null, { pendingDir })`——path 是 null，而守卫只处理了「有 path 就
 * switchSingleTabTo」，没有 else 分支，于是函数什么也没做就返回了当前标签。
 * 顶栏 ＋ / ⌘N / 文件夹右键「新建文件」/ 欢迎页主按钮全走这条路，一起哑掉。
 *
 * 语义和 switchSingleTabTo 对齐：先把当前文件的改动落盘，再把标签改成草稿
 *（path = null + pendingDir），initFileSync 的 effect 看到 path 变了会自动
 * 切到草稿态。
 */
async function switchSingleTabToDraft(pendingDir: string): Promise<void> {
  const tab = getActiveTab() ?? tabs.list[0];
  if (!tab) return;

  // 先落盘再改状态（同 switchSingleTabTo）。
  // 草稿的 tab.dirty 一直是 false（setTabDirty 对 draft 早退），所以对草稿
  // 不能只靠 tab.dirty 判断——直接调，flushSave 内部对干净的草稿本就是 no-op。
  if (flushSave && (tab.dirty || tab.path === null)) {
    await flushSave();
  }
  // 落盘失败（磁盘满/没权限）：tab.dirty 还亮着，内容只在内存里。
  // 这时候重置标签等于把用户刚打的字丢掉——宁可这次新建不生效。
  if (tab.dirty) return;

  // 多标签模式下开过好几个、然后才关掉开关的情况：顺手收敛成一个
  if (tabs.list.length > 1) {
    tabs.list = [tab];
  }
  tab.path = null;
  tab.title = "未命名";
  tab.pendingDir = pendingDir;
  tab.dirty = false;
  tabs.activeId = tab.id;
}

/**
 * 新建空白标签
 *
 * 单文件模式下这个函数**不会真的新建**：已经有标签就复用那一个
 *（新建文档 = 复用那个标签并就地重置为草稿，见 switchSingleTabToDraft）。
 * 守卫放在这里而不是每个调用点，是因为调用点有 5 处（⌘T、标签栏的 +、
 * 命令面板、两个「在新标签页打开」菜单项），漏一个就会在单文件模式下
 * 冒出第二个标签。启动时那次调用（列表为空）不受影响。
 */
export function newTab(
  path: string | null = null,
  opts: { pendingDir?: string } = {},
): string {
  if (!settings.useTabs && tabs.list.length > 0) {
    const current = getActiveTab() ?? tabs.list[0];
    tabs.activeId = current.id;
    if (path) void switchSingleTabTo(path);
    else if (opts.pendingDir) void switchSingleTabToDraft(opts.pendingDir);
    return current.id;
  }
  const name = path ? path.split("/").pop() || path : "未命名";
  const tab: Tab = {
    id: genId(),
    path,
    title: name,
    dirty: false,
    pendingDir: opts.pendingDir,
  };
  tabs.list = [...tabs.list, tab];
  tabs.activeId = tab.id;
  return tab.id;
}

/**
 * 草稿落盘成功后调用：把标签从「草稿」改成「正式文件」。
 * pendingDir 清掉，之后走正常的按 path 保存。
 */
export function setTabPath(id: string, path: string, title: string): void {
  const t = tabs.list.find((x) => x.id === id);
  if (!t) return;
  t.path = path;
  t.title = title;
  t.pendingDir = undefined;
}

/**
 * 关闭标签
 *
 * 关的是当前激活标签且有改动 → **先落盘，不弹确认**。
 * 这跟文件头写的单文件模式规矩是同一条：已经有 1.5s 自动保存了，
 * "未保存"这个状态本来就很短命，再弹窗只是打断。
 *
 * 只有一种情况该问用户：落盘**失败**了（磁盘满、权限、文件被别人锁住）。
 * 这时 dirty 还是 true，继续关就是真的丢内容，所以必须问。
 *
 * @param opts.flush 传 false = 不要落盘，直接关。
 *   给 closeTabByPath 用：那条路径是「文件已经被删/进废纸篓了」才调的，
 *   这时候落盘会**把刚删掉的文件又写回来**。
 * @param opts.record 传 false = 不记进「最近关闭」栈（⌘⇧T 用）。
 *   给「文件已经不在了」的关闭路径用：重开这种标签只会得到一个打不开的标签。
 */
export async function closeTab(
  id: string,
  opts: { flush?: boolean; record?: boolean } = {},
): Promise<void> {
  const { flush = true, record = true } = opts;
  const idx = tabs.list.findIndex((t) => t.id === id);
  if (idx < 0) return;

  const tab = tabs.list[idx];

  if (flush && tab.id === tabs.activeId && tab.dirty && flushSave) {
    await flushSave();
  }

  // await 期间列表可能已经变了（比如用户又关了别的标签），重新定位。
  const freshIdx = tabs.list.findIndex((t) => t.id === id);
  if (freshIdx < 0) return;

  if (flush && tabs.list[freshIdx].dirty) {
    const ok = await confirmDialog(
      `「${tab.title}」的改动没能保存成功，关掉就会丢失。仍然关闭？`,
      { title: "改动未保存", kind: "warning", okLabel: "仍然关闭", cancelLabel: "取消" },
    );
    if (!ok) return;
  }

  if (record) recordClosedPath(tabs.list[freshIdx].path);

  const newList = tabs.list.filter((t) => t.id !== id);
  tabs.list = newList;

  // 如果关的是当前激活 → 激活邻居
  if (tabs.activeId === id) {
    if (newList.length === 0) {
      tabs.activeId = null;
    } else {
      // 优先激活右边，没有就左边
      const newIdx = Math.min(freshIdx, newList.length - 1);
      tabs.activeId = newList[newIdx].id;
    }
  }
}

/**
 * 关闭其他标签 / 全部（保留激活的）
 */
export async function closeOtherTabs(): Promise<void> {
  const active = getActiveTab();
  if (!active) {
    tabs.list = [];
    tabs.activeId = null;
    return;
  }

  // 保留的是激活标签本身，所以它的改动要落盘
  if (active.dirty && flushSave) {
    await flushSave();
  }

  // 其他标签在「切走时落盘」之后正常不会是 dirty。
  // 真出现只能是之前某次落盘失败，那些内容已经找不回来了，所以要问一句。
  if (tabs.list.some((t) => t.id !== active.id && t.dirty)) {
    const ok = await confirmDialog(
      "有标签的改动没能保存成功，关掉就会丢失。仍然关闭其他标签？",
      { title: "改动未保存", kind: "warning", okLabel: "仍然关闭", cancelLabel: "取消" },
    );
    if (!ok) return;
  }

  tabs.list = [active];
}

/**
 * 关闭某个标签右侧的全部标签
 */
export async function closeTabsToTheRight(id: string): Promise<void> {
  const idx = tabs.list.findIndex((t) => t.id === id);
  if (idx < 0) return;
  const doomed = tabs.list.slice(idx + 1);
  if (doomed.length === 0) return;

  // 要关掉的里面包含当前激活标签 → 它的改动只存在于 currentFile.dirty，先落盘
  if (doomed.some((t) => t.id === tabs.activeId)) {
    await flushActiveTab();
  }

  if (tabs.list.slice(idx + 1).some((t) => t.dirty)) {
    const ok = await confirmDialog(
      "右侧有标签的改动没能保存成功，关掉就会丢失。仍然关闭？",
      { title: "改动未保存", kind: "warning", okLabel: "仍然关闭", cancelLabel: "取消" },
    );
    if (!ok) return;
  }

  tabs.list = tabs.list.slice(0, idx + 1);
  if (!tabs.list.some((t) => t.id === tabs.activeId)) {
    tabs.activeId = id;
  }
}

/**
 * 激活标签
 *
 * 必须先把当前标签落盘再换 activeId——原因见 flushActiveTab 的注释。
 * 修之前这里是「只改 activeId」，多标签模式下 1.5 秒内切走就会静默丢掉刚打的字。
 * 单文件模式那条路径（switchSingleTabTo）一直是对的，多标签这条漏了。
 */
export async function activateTab(id: string): Promise<void> {
  if (id === tabs.activeId) return;
  if (!tabs.list.some((t) => t.id === id)) return;
  flushRecentOrder();
  await flushActiveTab();
  // 落盘期间标签可能已经被关掉了
  if (!tabs.list.some((t) => t.id === id)) return;
  tabs.activeId = id;
}

/**
 * 标签标记 dirty
 * - 由 cathaya.svelte.ts 的 onUpdate 调
 */
export function setTabDirty(path: string | null, dirty: boolean): void {
  if (!path) return;
  for (const tab of tabs.list) {
    if (tab.path === path) {
      tab.dirty = dirty;
    }
  }
}

/**
 * 文件被删掉（废纸篓 / 永久删除 / 被外部删除）→ 关标签
 *
 * 传 flush: false 是**必须的**：文件已经不在了，这时候落盘会把它又写回来。
 * 同时 record: false——文件都没了，记进「最近关闭」栈只会在 ⌘⇧T 时开出幽灵标签。
 */
export function closeTabByPath(path: string): void {
  const tab = tabs.list.find((t) => t.path === path);
  if (tab) {
    void closeTab(tab.id, { flush: false, record: false });
  }
}

// ===== 最近关闭（⌘⇧T）=====
//
// 内存态、**不落盘**：重启后是空栈——"最近关闭"本来就该跟着这次会话结束，
// 存下来反而会在下次启动时诱使人重开一堆早就不看的文件。
//
// 压栈规则（作者没定，这里定死）：同一路径重复关闭时，先把栈里的旧位置摘掉
// 再压栈顶。否则同一个文件会占掉好几格，⌘⇧T 要连按几次才轮到真正最近关的那个。
// 栈上限 20：再深也没人翻，超限丢最旧。
//
// 哪些关闭会记账：只有 closeTab 的常规路径（⌘W / 标签的 × / 右键关闭）。
// 「关闭其他」「关闭右侧全部」不记——那是清场动作，记一堆进去只会让 ⌘⇧T
// 变成逐个恢复的啰嗦体验；文件已被删掉的关闭（closeTabByPath / 失效文件清理）
// 也不记，重开只会得到一个打不开的标签。
const MAX_RECENTLY_CLOSED = 20;
let recentlyClosed: string[] = [];

function recordClosedPath(path: string | null): void {
  if (!path) return; // 草稿（还没落盘）没有可重开的路径
  recentlyClosed = [path, ...recentlyClosed.filter((p) => p !== path)].slice(
    0,
    MAX_RECENTLY_CLOSED,
  );
}

/**
 * 重开最近关闭的标签（⌘⇧T，PRD §3.1.6）。
 *
 * - 多标签模式：按路径开标签；那个文件已经开着就激活它（等于"切回去"）。
 * - 单文件模式：走 openFileInTab 的同一条路，把唯一那个标签切回该文件——
 *   不会多出第二个标签，也不会掉进"一个标签都没有"的死状态。
 * - 没有可重开的（栈空 / 文件已被删掉）：什么都不做，**不弹 toast**——
 *   这是静默的"没东西可重开"，不是错误。
 */
export async function reopenClosedTab(): Promise<void> {
  while (recentlyClosed.length > 0) {
    const path = recentlyClosed[0];
    recentlyClosed.shift();
    // 关了之后又删掉的文件：丢掉这一条，别开一个打不开的标签。
    // 探测失败按"存在"处理——不因为一次 IPC 抖动吞掉用户的重开意图。
    const alive = await invoke<boolean>("file_exists", { path }).catch(() => true);
    if (!alive) continue;
    await openFileInTab(path);
    return;
  }
}

/**
 * 文件路径变了 → 更新标签 title
 * （重命名后调用）
 */
export function renameTabTitle(oldPath: string, newPath: string): void {
  for (const tab of tabs.list) {
    if (tab.path === oldPath) {
      tab.path = newPath;
      tab.title = newPath.split("/").pop() || newPath;
    }
  }
}

/**
 * 重排标签（拖拽）
 */
export function reorderTabs(fromIndex: number, toIndex: number): void {
  if (fromIndex === toIndex) return;
  if (fromIndex < 0 || fromIndex >= tabs.list.length) return;
  if (toIndex < 0 || toIndex >= tabs.list.length) return;
  const newList = [...tabs.list];
  const [moved] = newList.splice(fromIndex, 1);
  newList.splice(toIndex, 0, moved);
  tabs.list = newList;
}

/**
 * 获取当前活跃 tab 的 path（方便 cathaya store 用）
 */
export function getActivePath(): string | null {
  return getActiveTab()?.path ?? null;
}

/**
 * 是否有任何脏标签（关窗口前确认）
 */
export function hasAnyDirty(): boolean {
  return tabs.list.some((t) => t.dirty);
}


// ===== 会话恢复（标签持久化）=====
//
// 修的问题是：以前完全不存标签，每次启动都回到欢迎页、文件夹树也是收起的，
// 每天开工要先做一遍同样的操作。这不是审美问题，是每天重复的操作成本。
//
// 存什么：只存 id + path。**不存内容**——标签只是"打开过哪些文件"的书签，
// 内容永远以磁盘为准。这样也不会出现"恢复出一个和磁盘不一致的幽灵标签"。

type PersistedTabs = {
  tabs: { id: string; path: string }[];
  activeId: string | null;
};

const TABS_PERSIST_DEBOUNCE = 400;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePersistTabs(): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void persistTabsNow();
  }, TABS_PERSIST_DEBOUNCE);
}

async function persistTabsNow(): Promise<void> {
  try {
    // 空白标签（path === null）不存：恢复一个"未命名"对用户没有价值，还占位置
    const toSave = tabs.list
      .filter((t) => t.path)
      .map((t) => ({ id: t.id, path: t.path as string }));
    await invoke("save_state", {
      key: "tabs",
      value: { tabs: toSave, activeId: tabs.activeId } satisfies PersistedTabs,
    });
  } catch (e) {
    console.warn("Failed to save tabs:", e);
  }
}

/**
 * 启动时调用：恢复上次的标签；没有可恢复的就建一个空白标签。
 *
 * 返回的 Promise 不用 await——它在后台跑，跑完会把 tabs 写回，
 * 而 initFileSync 建的 $effect 会自动跟着 activeId 变化加载文件。
 */
export async function initTabs(): Promise<void> {
  let restored = false;
  try {
    const saved = await invoke<PersistedTabs | null>("load_state", { key: "tabs" });
    if (saved?.tabs?.length) {
      // 过滤掉磁盘上已经没有的文件。
      // 以前是无条件按 path 打开：文件被移走/删掉之后，每次启动都会去开它，
      // 控制台抛 "Failed to watch ...: No path was found."，用户只看到一句
      // 莫名其妙的报错（2026-12-09 作者打开桌面上的 PDF 实测到）。
      const alive = await Promise.all(
        saved.tabs.map(async (t) => ({
          ...t,
          ok: await invoke<boolean>("file_exists", { path: t.path }).catch(() => true),
        })),
      );
      const usable = alive.filter((t) => t.ok);
      const dropped = alive.length - usable.length;
      if (dropped > 0) {
        showToast(`${dropped} 个上次打开的文件已不存在，已从标签栏移除`);
      }
      if (usable.length > 0) {
        tabs.list = usable.map((t) => ({
          id: t.id,
          path: t.path,
          title: t.path.split("/").pop() || t.path,
          dirty: false,
        }));
        tabs.activeId = tabs.list.some((t) => t.id === saved.activeId)
          ? saved.activeId
          : tabs.list[0].id;
        restored = true;
      }
    }
  } catch (e) {
    console.warn("Failed to restore tabs:", e);
  }

  // 恢复失败 / 本来就没有 → 保证至少有一个标签
  if (!restored && tabs.list.length === 0) newTab();

  // 任何结构变化都落盘。只追踪 id/path——故意不追踪 dirty，
  // 否则每敲一个字都会写一次 settings 文件。
  $effect.root(() => {
    $effect(() => {
      void tabs.activeId;
      void tabs.list.length;
      void tabs.list.map((t) => t.id + "\u0000" + (t.path ?? "")).join("\u0001");
      schedulePersistTabs();
    });
  });
}
