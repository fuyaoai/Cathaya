// Cathaya 侧边栏状态 + 持久化
//
// 持久化数据（在 app data 目录 app.cathaya.editor/）：
//   - recent.json   最近文件（最多 100 个，置顶项不占额度）
//   - folders.json  添加到侧边栏的顶层文件夹列表
//   - ui.json       侧边栏折叠状态 + 两区各自折叠状态 + 分隔线位置
//
// 全部走 Rust 端 load_state / save_state，原子写

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { SvelteMap } from "svelte/reactivity";

// ===== 数据结构 =====

export type DirEntry = {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified: number | null;
  extension: string | null;
  /** 是否符号链接（PRD §3.1.3-A ⑤） */
  is_symlink: boolean;
  /** 链接目标（Rust canonicalize 后的真实路径；断链为 null） */
  link_target: string | null;
  /** 链接是否断链（目标不存在） */
  link_broken: boolean;
  /** 是否 Finder 替身文件（.alias 扩展名或 Apple alias 内容签名；只识别不解析） */
  is_alias: boolean;
};

export type DirListing = {
  path: string;
  entries: DirEntry[];
  error: string | null;
};

export type RecentFile = {
  path: string;
  name: string;
  openedAt: number; // unix timestamp
  /** 文件最后修改时间（unix ms）。排序用（打开不改排序，修改才浮顶）；未知时回退 openedAt */
  modifiedAt?: number;
  pinned?: boolean;
};

// ===== 全局状态 =====

// 布局状态模型（PRD §3.1.3 决策 D3）：
//   collapsed          = ⌘\ 收掉整个侧边栏，和下面两个正交
//   recentCollapsed    = 「最近」区自己折叠
//   foldersCollapsed   = 「文件夹」区自己折叠
//   splitRatio         = 展开时「最近」区占的高度比例（0~1）
//   width              = 侧边栏宽度（px，右侧拖拽手柄调整）
//
// 关键：两个区**各自独立**，「两个都折叠」是合法状态，不是 bug。
// 不做三态互斥——用户明确否掉了那个方案。
export const sidebar = $state<{
  collapsed: boolean;
  recentCollapsed: boolean;
  foldersCollapsed: boolean;
  splitRatio: number;
  width: number;
  folders: string[];
  expanded: Set<string>;
  recent: RecentFile[];
  /** 已加载的目录内容（响应式缓存，供 FolderTree 拉平 + 虚拟滚动用） */
  dirListings: Map<string, DirListing>;

  /** 正在加载的目录（去重用） */
  loadingDirs: Set<string>;
  /** 当前文件夹区的拉平路径列表（供 ⌘A 全选用） */
  folderFlatPaths: string[];
}>({
  collapsed: false,
  recentCollapsed: false,
  foldersCollapsed: false,
  splitRatio: 0.4,
  width: 280,
  folders: [],
  expanded: new Set(),
  recent: [],
  // SvelteMap（不是原生 Map）：`.set()` 要能触发响应式重算。
  // 2026-12-15 换的——之前是普通 Map，见 ensureDirLoaded 里的注释。
  dirListings: new SvelteMap(),
  loadingDirs: new Set(),
  folderFlatPaths: [],
});

export function setFolderFlatPaths(paths: string[]): void {
  sidebar.folderFlatPaths = paths;
}

const RECENT_MAX = 100;

/** 分隔线能拖到的极限：两边各至少留这么多比例，免得拖成 0 高度 */
const SPLIT_MIN = 0.15;
const SPLIT_MAX = 0.85;

// ===== 持久化 =====

type UiState = {
  collapsed?: boolean;
  recentCollapsed?: boolean;
  foldersCollapsed?: boolean;
  splitRatio?: number;
  width?: number;
  /**
   * 文件夹树的展开路径。
   *
   * 以前没存这个：每次启动树全是收起的，用户每天开工都要重新点开一遍文件夹。
   * 这是「每天都要承担的重复操作成本」，不是审美问题。
   */
  expanded?: string[];
};

async function loadPersistedState(): Promise<void> {
  try {
    const recent = await invoke<RecentFile[] | null>("load_state", { key: "recent" });
    if (recent) sidebar.recent = recent;
  } catch (e) {
    console.warn("Failed to load recent:", e);
  }
  try {
    const folders = await invoke<string[] | null>("load_state", { key: "folders" });
    if (folders) sidebar.folders = folders;
  } catch (e) {
    console.warn("Failed to load folders:", e);
  }
  try {
    const ui = await invoke<UiState | null>("load_state", { key: "ui" });
    if (ui) {
      sidebar.collapsed = ui.collapsed ?? false;
      sidebar.recentCollapsed = ui.recentCollapsed ?? false;
      sidebar.foldersCollapsed = ui.foldersCollapsed ?? false;
      sidebar.splitRatio = clampSplit(ui.splitRatio ?? 0.4);
      sidebar.width = clampWidth(ui.width ?? 280);
      if (ui.expanded?.length) {
        // 顺序：先把目录内容读进来，再标记展开。
        // （现在 dirListings 是 SvelteMap，顺序反了也不会再「展开了但空的」，
        //   但这个顺序本身没错，留着。）
        await Promise.all(ui.expanded.map((p) => ensureDirLoaded(p)));
        sidebar.expanded = new Set(ui.expanded);
      }
    }
  } catch (e) {
    console.warn("Failed to load ui state:", e);
  }
}

async function persistRecent(): Promise<void> {
  try {
    await invoke("save_state", { key: "recent", value: sidebar.recent });
  } catch (e) {
    console.warn("Failed to save recent:", e);
  }
}

async function persistFolders(): Promise<void> {
  try {
    await invoke("save_state", { key: "folders", value: sidebar.folders });
  } catch (e) {
    console.warn("Failed to save folders:", e);
  }
}

async function persistUi(): Promise<void> {
  try {
    await invoke("save_state", {
      key: "ui",
      value: {
        collapsed: sidebar.collapsed,
        recentCollapsed: sidebar.recentCollapsed,
        foldersCollapsed: sidebar.foldersCollapsed,
        splitRatio: sidebar.splitRatio,
        width: sidebar.width,
        expanded: [...sidebar.expanded],
      } satisfies UiState,
    });
  } catch (e) {
    console.warn("Failed to save ui state:", e);
  }
}

// ===== 最近文件 =====

/**
 * 加入最近列表。
 *
 * **重排策略（防跳动）**：打开一个**已在列表里**的文件只刷新 openedAt/modifiedAt，
 * **不改变位置**——纯阅读不该让列表乱跳（作者 2026-11-02 拍板，对齐 Bear/Apple Notes
 * 的「按修改时间排 + 延迟重排」做法）。真正的重排在 flushRecentOrder()，
 * 只在「切换到另一个文件」或「应用启动」时统一应用。
 * 只有**首次打开**（列表里没有）才从顶部插入——那是有意的导航动作。
 *
 * 截断规则：只对**未置顶**的项做 100 条上限，置顶项永不被挤掉（PRD §3.1.3 区域 1）。
 */
export function addToRecent(path: string, mtimeMs?: number): void {
  const name = path.split("/").pop() || path;
  const existing = sidebar.recent.find((r) => r.path === path);

  if (existing) {
    // 原地刷新，不动位置
    sidebar.recent = sidebar.recent.map((r) =>
      r.path === path
        ? { ...r, openedAt: Date.now(), modifiedAt: mtimeMs ?? r.modifiedAt }
        : r,
    );
    persistRecent();
    return;
  }

  const head: RecentFile = {
    path,
    name,
    openedAt: Date.now(),
    modifiedAt: mtimeMs ?? Date.now(),
  };

  sidebar.recent = capRecent([head, ...sidebar.recent]);
  persistRecent();
}

/**
 * 记录「文件被修改」：只刷新 modifiedAt，**不重排**。
 * 浮顶动作统一由 flushRecentOrder() 在切换文件/启动时应用。
 * 只改内存不落盘——这是高频路径（自动保存每几秒一次），落盘统一推迟到 flush，
 * 退出前没来得及 flush 顶多损失一点排序信息，无内容损失。
 */
export function touchRecentModified(path: string, mtimeMs: number): void {
  sidebar.recent = sidebar.recent.map((r) =>
    r.path === path ? { ...r, modifiedAt: mtimeMs } : r,
  );
}

/**
 * 把「修改过」的文件浮到它们该在的位置：置顶优先，其余按 modifiedAt（回退 openedAt）降序。
 * 稳定排序：键相同的项保持原相对顺序，不会莫名互摸。
 */
export function flushRecentOrder(): void {
  const stamp = (r: RecentFile): number => r.modifiedAt ?? r.openedAt;
  const sorted = [...sidebar.recent].sort((a, b) => {
    if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
    return stamp(b) - stamp(a);
  });
  // 顺序没变就不落盘，省一次写盘
  if (sorted.length === sidebar.recent.length && sorted.every((r, i) => r === sidebar.recent[i])) {
    return;
  }
  sidebar.recent = sorted;
  persistRecent();
}

function capRecent(list: RecentFile[]): RecentFile[] {
  let unpinnedSeen = 0;
  return list.filter((r) => {
    if (r.pinned) return true;
    unpinnedSeen += 1;
    return unpinnedSeen <= RECENT_MAX;
  });
}

export function removeFromRecent(path: string): void {
  sidebar.recent = sidebar.recent.filter((r) => r.path !== path);
  persistRecent();
}

/** 清空只清未置顶的——置顶是用户明确表达过「这个别动」 */
export function clearRecent(): void {
  sidebar.recent = sidebar.recent.filter((r) => r.pinned);
  persistRecent();
}

export function togglePinned(path: string): void {
  const next = sidebar.recent.map((r) =>
    r.path === path ? { ...r, pinned: !r.pinned } : r,
  );
  // 置顶项排前面，各自内部保持原来的时间序
  next.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
  sidebar.recent = capRecent(next);
  persistRecent();
}

/** 文件被移动/重命名后，最近列表里的旧路径要跟着走，否则变成死链 */
export function updateRecentPath(from: string, to: string): void {
  let hit = false;
  sidebar.recent = sidebar.recent.map((r) => {
    if (r.path !== from) return r;
    hit = true;
    return { ...r, path: to, name: to.split("/").pop() || to };
  });
  if (hit) persistRecent();
}

// ===== 文件夹 =====

export async function addFolder(path: string): Promise<void> {
  if (!sidebar.folders.includes(path)) {
    sidebar.folders = [...sidebar.folders, path];
    persistFolders();
  }
  // 默认展开（等加载完再展开，避免"展开但空"）
  if (!sidebar.expanded.has(path)) await toggleExpanded(path);
  syncDirWatcher();
}

export function removeFolder(path: string): void {
  sidebar.folders = sidebar.folders.filter((f) => f !== path);
  persistFolders();
  syncDirWatcher();
}

/**
 * 展开/折叠文件夹。
 *
 * 展开时**先加载目录内容再改 expanded**，否则 flattenTree 的 walk 会拿不到数据，
 * 导致「文件夹展开了但里面是空的」→ 用户以为没点上，再点一次（缓存命中才出内容）。
 * 折叠是纯 UI 动作，不需要等。
 */
export async function toggleExpanded(path: string): Promise<void> {
  const isExpanded = sidebar.expanded.has(path);
  if (isExpanded) {
    // 折叠：直接改，不需要等数据
    const next = new Set(sidebar.expanded);
    next.delete(path);
    sidebar.expanded = next;
  } else {
    // 展开：先确保内容加载完毕，再标记展开
    await ensureDirLoaded(path);
    const next = new Set(sidebar.expanded);
    next.add(path);
    sidebar.expanded = next;
  }
  schedulePersistUi();
}

/** 折叠某个路径下的所有子项（右键「折叠全部子项」） */
export function collapseSubtree(path: string): void {
  const prefix = path.endsWith("/") ? path : path + "/";
  const next = new Set<string>();
  for (const p of sidebar.expanded) {
    if (p !== path && !p.startsWith(prefix)) next.add(p);
  }
  sidebar.expanded = next;
  schedulePersistUi();
}

/**
 * 展开/折叠会连续发生（点开一层再点开下一层），防抖一下免得连续写盘。
 * 拖动分隔线/宽度的做法不同（松手才写），理由见 setSplitRatio 的注释。
 */
function schedulePersistUi(): void {
  if (uiPersistTimer) clearTimeout(uiPersistTimer);
  uiPersistTimer = setTimeout(() => {
    uiPersistTimer = null;
    void persistUi();
  }, 400);
}
let uiPersistTimer: ReturnType<typeof setTimeout> | null = null;

// ===== 折叠 / 分隔线 =====

export function toggleSidebar(): void {
  sidebar.collapsed = !sidebar.collapsed;
  persistUi();
}

export function toggleRecentSection(): void {
  sidebar.recentCollapsed = !sidebar.recentCollapsed;
  persistUi();
}

export function toggleFoldersSection(): void {
  sidebar.foldersCollapsed = !sidebar.foldersCollapsed;
  persistUi();
}

function clampSplit(v: number): number {
  if (!Number.isFinite(v)) return 0.4;
  return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, v));
}

/** 拖动过程中调用：只改内存，不落盘（不然一次拖拽写几十个文件） */
export function setSplitRatio(v: number): void {
  sidebar.splitRatio = clampSplit(v);
}

/** 松手时调用一次，落盘 */
export function commitSplitRatio(): void {
  persistUi();
}

// ===== 侧边栏宽度（右侧手柄拖拽调整） =====

/** 拖宽的下限/上限：太窄显示不了文件名，太宽挤占内容区 */
const WIDTH_MIN = 180;
const WIDTH_MAX = 480;

function clampWidth(v: number): number {
  if (!Number.isFinite(v)) return 280;
  return Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, v));
}

/** 拖动过程中调用：只改内存，不落盘（跟 splitRatio 同一套做法） */
export function setSidebarWidth(v: number): void {
  sidebar.width = clampWidth(v);
}

/** 松手时调用一次，落盘 */
export function commitSidebarWidth(): void {
  persistUi();
}

// ===== 文件夹树读取（带缓存） =====

const dirCache = new Map<string, { listing: DirListing; at: number }>();
const CACHE_TTL = 5000; // 5s

export async function listDir(path: string, force = false): Promise<DirListing> {
  const cached = dirCache.get(path);
  if (!force && cached && Date.now() - cached.at < CACHE_TTL) {
    return cached.listing;
  }
  const listing = await invoke<DirListing>("list_dir", { path });
  dirCache.set(path, { listing, at: Date.now() });
  return listing;
}

/**
 * 确保某目录已加载进响应式 sidebar.dirListings。
 *
 * 组件（FolderTree）通过调用这个函数来请求数据；多次调用会被 loadingDirs 去重。
 * 失败时也会写入一条 error listing，避免组件无限重试。
 */
export async function ensureDirLoaded(path: string): Promise<void> {
  if (sidebar.loadingDirs.has(path)) return;

  const cached = dirCache.get(path);
  if (cached && Date.now() - cached.at < CACHE_TTL) {
    sidebar.dirListings.set(path, cached.listing);
    return;
  }

  sidebar.loadingDirs = new Set(sidebar.loadingDirs).add(path);
  try {
    const listing = await listDir(path);
    sidebar.dirListings.set(path, listing);
  } catch (e) {
    sidebar.dirListings.set(path, { path, entries: [], error: String(e) });
  } finally {
    const next = new Set(sidebar.loadingDirs);
    next.delete(path);
    sidebar.loadingDirs = next;
  }
}

/**
 * 失效某个目录的缓存，让下一次 ensureDirLoaded 重新读盘。
 *
 * ⚠️ 只删 dirCache，**不删 sidebar.dirListings**（stale-while-revalidate）。
 * 2026-12-15 改的。之前两边一起删，结果：新建/删除/改名后
 *   ① 树立刻空一帧（目录内容被删了）→ 用户看到「卡一下」；
 *   ② 重读回来的新区目 .set() 进普通 Map 不触发响应式 → 树再也不更新，
 *      得手动折叠再展开才显示。
 * 现在：旧内容留在屏幕上直到新区目回来，`.set()` 进 SvelteMap 直接就地刷新。
 */
export function invalidateDirCache(path?: string): void {
  if (path) {
    dirCache.delete(path);
  } else {
    dirCache.clear();
  }
}

/** 单调递增的版本号。改了文件系统就 ++，树靠它知道该重读了 */
export const fsVersion = $state({ n: 0 });

/** 让某个目录（以及它的父目录）的缓存失效并触发重渲染 */
export function markDirty(...paths: string[]): void {
  for (const p of paths) {
    if (!p) continue;
    invalidateDirCache(p);
    const parent = parentOf(p);
    if (parent) invalidateDirCache(parent);
  }
  fsVersion.n += 1;
}

export function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i > 0 ? path.substring(0, i) : "";
}

export function baseName(path: string): string {
  return path.split("/").pop() || path;
}

// ===== 文件系统操作 =====

export async function createNewDir(parentPath: string, name: string): Promise<string> {
  const newPath = `${parentPath}/${name}`;
  await invoke("create_dir", { path: newPath });
  markDirty(parentPath);
  return newPath;
}

export async function createNewFile(parentPath: string, name: string): Promise<string> {
  const withExt = /\.[a-z0-9]+$/i.test(name) ? name : `${name}.md`;
  const newPath = `${parentPath}/${withExt}`;
  await invoke("create_file", { path: newPath });
  markDirty(parentPath);
  return newPath;
}

/** 默认删除：进废纸篓，可撤销，所以调用方不需要弹确认 */
export async function trashPath(path: string): Promise<void> {
  await invoke("trash_path", { path });
  removeFromRecent(path);
  markDirty(path);
}

/** 永久删除：调用方**必须**先确认 */
export async function deletePathPermanently(path: string): Promise<void> {
  await invoke("delete_path", { path });
  removeFromRecent(path);
  markDirty(path);
}

/** 创建副本，返回新路径 */
export async function copyFile(path: string): Promise<string> {
  const newPath = await invoke<string>("copy_file", { path });
  markDirty(path);
  return newPath;
}

/** 移动 / 重命名。会顺手把最近列表里的路径修好 */
export async function renamePath(from: string, to: string): Promise<void> {
  await invoke("rename_path", { from, to });
  updateRecentPath(from, to);
  markDirty(from, to);
}

export async function revealInFinder(path: string): Promise<void> {
  await invoke("reveal_in_finder", { path });
}

// ===== 初始化 =====

// ===== 目录监听（PRD §5.2：Finder 改动 → 侧边栏自动刷新） =====
//
// Rust 端 notify 递归监听已导入的文件夹，新建/删除/改名通过 "dir-changed"
// 事件推过来。前端收到后失效相关缓存 + fsVersion++，flattenTree 的 derived
// 自动重算，侧边栏和搜索结果跟着刷新——不再需要重启才看到 Finder 里的改动。

/** dir-changed 监听是否已注册（只注册一次，活到进程结束） */
let dirListenerReady: Promise<void> | null = null;

let dirChangeTimer: ReturnType<typeof setTimeout> | null = null;
let pendingDirs: string[] = [];

/** 和 Rust 侧 IGNORED_DIR_SEGMENTS 保持一致的前端过滤（兜底双保险）。
   这些目录：变化不触发刷新、树里不显示、搜索不遍历。 */
export const IGNORED_DIR_SEGMENTS = [".git", "node_modules", ".obsidian", ".Trash", "target"];

function shouldIgnoreDirChange(path: string): boolean {
  if (path.endsWith(".tmp")) return true;
  const segments = path.split("/");
  return segments.some((s) => IGNORED_DIR_SEGMENTS.includes(s));
}

async function handleDirChanged(payload: { path: string; kind: string }): Promise<void> {
  if (shouldIgnoreDirChange(payload.path)) return;
  // 高频事件（git checkout、批量拷贝）合并成一次刷新，避免每事件都重算树
  pendingDirs.push(payload.path);
  if (dirChangeTimer) clearTimeout(dirChangeTimer);
  dirChangeTimer = setTimeout(() => {
    dirChangeTimer = null;
    const dirs = pendingDirs;
    pendingDirs = [];
    markDirty(...dirs);
  }, 200);
}

/** 把当前文件夹列表同步给 Rust 的递归监听器（fire-and-forget） */
function syncDirWatcher(): void {
  void invoke("watch_folders", { paths: sidebar.folders }).catch(() => {
    // 监听失败不影响主功能，侧边栏只是不自动刷新
  });
}

function ensureDirListener(): void {
  if (dirListenerReady) return;
  dirListenerReady = listen<{ path: string; kind: string }>("dir-changed", (e) => {
    void handleDirChanged(e.payload);
  }).then(() => {
    syncDirWatcher();
  });
}

export async function initSidebar(): Promise<void> {
  await loadPersistedState();
  // 启动时按修改时间归位一次（旧数据没有 modifiedAt → 等价于保持原序，平滑迁移）
  flushRecentOrder();
  ensureDirListener();
  syncDirWatcher();
}
