// Cathaya 多标签页状态
//
// 设计：
// - 标签数组按打开顺序排（不重排，仅切换激活）
// - 每个标签独立持有 path + dirty + view 状态
// - 当前激活标签 = activeTabId
// - 不持久化标签列表（关窗口关掉重开=重新打开）——P3 简单实现
//   （P3.1 可以加 session 恢复）
//
// 单文件模式（settings.useTabs === false）：
//   不新增标签，永远复用同一个，点开新文件就地换掉。
//   语义是老大定的：**先自动保存，然后直接换，不弹确认**——因为已经有 1.5s
//   自动保存了，"未保存"这个状态本来就很短命，再弹窗只是打断。

import { settings } from "./settings.svelte";

export type Tab = {
  id: string; // 唯一 ID
  path: string | null; // null = 空白标签
  title: string; // 文件名或"未命名"
  dirty: boolean; // 有未保存改动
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
  // 0) 单文件模式：只有一个标签，就地换内容
  if (!settings.useTabs) {
    return switchSingleTabTo(path);
  }
  // 1) 已有？激活
  const existing = tabs.list.find((t) => t.path === path);
  if (existing) {
    tabs.activeId = existing.id;
    return existing.id;
  }
  // 2) 当前是空白标签？复用
  const current = getActiveTab();
  if (current && current.path === null && !current.dirty) {
    const name = path.split("/").pop() || path;
    current.path = path;
    current.title = name;
    return current.id;
  }
  // 3) 新建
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
 * 新建空白标签
 *
 * 单文件模式下这个函数**不会真的新建**：已经有标签就复用那一个。
 * 守卫放在这里而不是每个调用点，是因为调用点有 5 处（⌘T、标签栏的 +、
 * 命令面板、两个「在新标签页打开」菜单项），漏一个就会在单文件模式下
 * 冒出第二个标签。启动时那次调用（列表为空）不受影响。
 */
export function newTab(path: string | null = null): string {
  if (!settings.useTabs && tabs.list.length > 0) {
    const current = getActiveTab() ?? tabs.list[0];
    tabs.activeId = current.id;
    if (path) void switchSingleTabTo(path);
    return current.id;
  }
  const name = path ? path.split("/").pop() || path : "未命名";
  const tab: Tab = {
    id: genId(),
    path,
    title: name,
    dirty: false,
  };
  tabs.list = [...tabs.list, tab];
  tabs.activeId = tab.id;
  return tab.id;
}

/**
 * 关闭标签
 * - 如果有脏数据 → 弹 confirm
 * - 激活下一个或上一个
 */
export function closeTab(id: string): void {
  const idx = tabs.list.findIndex((t) => t.id === id);
  if (idx < 0) return;

  const tab = tabs.list[idx];
  if (tab.dirty) {
    const ok = confirm(`"${tab.title}" 有未保存的改动，确定关闭？`);
    if (!ok) return;
  }

  const newList = tabs.list.filter((t) => t.id !== id);
  tabs.list = newList;

  // 如果关的是当前激活 → 激活邻居
  if (tabs.activeId === id) {
    if (newList.length === 0) {
      tabs.activeId = null;
    } else {
      // 优先激活右边，没有就左边
      const newIdx = Math.min(idx, newList.length - 1);
      tabs.activeId = newList[newIdx].id;
    }
  }
}

/**
 * 关闭其他标签 / 全部（保留激活的）
 */
export function closeOtherTabs(): void {
  if (!tabs.activeId) {
    tabs.list = [];
    return;
  }
  const active = tabs.list.find((t) => t.id === tabs.activeId);
  if (!active) {
    tabs.list = [];
    tabs.activeId = null;
    return;
  }
  // 是否有其他脏数据
  const othersDirty = tabs.list.some(
    (t) => t.id !== tabs.activeId && t.dirty,
  );
  if (othersDirty) {
    const ok = confirm("其他标签有未保存的改动，确定关闭？");
    if (!ok) return;
  }
  tabs.list = [active];
}

/**
 * 激活标签
 */
export function activateTab(id: string): void {
  if (tabs.list.some((t) => t.id === id)) {
    tabs.activeId = id;
  }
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
 * 文件被外部删除 → 关标签
 */
export function closeTabByPath(path: string): void {
  const tab = tabs.list.find((t) => t.path === path);
  if (tab) {
    closeTab(tab.id);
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
