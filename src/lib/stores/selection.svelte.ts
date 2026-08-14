// 侧边栏两区的选中态模型（PRD 决策 D4）。
//
// 两套交互：
//   - 主路径（无模式）：⌘+点击 加选、⇧+点击 连选、⌘A 全选本区
//   - 辅助路径（显式模式）：⋯ → 批量管理 → 复选框 + 底部工具条，Esc 退出
//
// 两区的选中态完全独立。在 A 区点击会清空 B 区的选中（作用域严格限本区）。
//
// 设计：
//   - selected 用 Set<string>，每次变更都重新创建，保证 Svelte 5 响应式触发
//   - anchor 记录 ⇧ 范围选中的起点
//   - mode 区分无模式多选 vs 显式批量管理模式

export type Region = "recent" | "folders";

export type SelectionState = {
  mode: boolean; // 显式批量管理模式
  selected: Set<string>; // 本区选中的 path
  anchor: string | null; // ⇧ 范围选中的锚点
};

export const selection = $state<{
  recent: SelectionState;
  folders: SelectionState;
  /** 当前活跃区，⌘A 全选时据此决定全选哪一区 */
  lastActiveRegion: Region;
  /** 焦点是否在侧边栏内（用于 ⌘A / Esc 的作用域判断） */
  sidebarFocused: boolean;
}>({
  recent: { mode: false, selected: new Set(), anchor: null },
  folders: { mode: false, selected: new Set(), anchor: null },
  lastActiveRegion: "recent",
  sidebarFocused: false,
});

export function setActiveRegion(region: Region): void {
  selection.lastActiveRegion = region;
}

export function setSidebarFocused(focused: boolean): void {
  selection.sidebarFocused = focused;
}

function freshSet<T>(s: Set<T>): Set<T> {
  return new Set(s);
}

// ===== 单选 / 加选 =====

/**
 * 点击某项时调用。
 * - cmd=false 且 shift=false：单选（清空其他，只选这一项）
 * - cmd=true：加选/反选（toggle）
 *
 * 无论哪种情况，都把 anchor 设为当前项，作为下次 ⇧ 范围选的起点。
 */
export function toggleSelect(region: Region, path: string, cmd: boolean): void {
  const s = selection[region];
  const next = freshSet(s.selected);

  if (cmd) {
    if (next.has(path)) next.delete(path);
    else next.add(path);
  } else {
    // 单选：如果只选这一项且已选中，则取消；否则单选它
    if (next.size === 1 && next.has(path)) {
      next.clear();
    } else {
      next.clear();
      next.add(path);
    }
  }

  selection[region] = { ...s, selected: next, anchor: path };

  // 跨区清空：点击 A 区会清空 B 区
  const other = region === "recent" ? "folders" : "recent";
  clearSelection(other);
}

// ===== 复选框 toggle（独立切换，不清空其他项） =====

/**
 * 复选框专用：单独切换某项的选中态，不影响其他已选项。
 * 也不跨区清空（复选框只在当前 mode 区内操作）。
 */
export function checkboxToggle(region: Region, path: string): void {
  const s = selection[region];
  const next = freshSet(s.selected);

  if (next.has(path)) next.delete(path);
  else next.add(path);

  selection[region] = { ...s, selected: next, anchor: path };
}

// ===== 范围选中 =====

/**
 * ⇧+点击 范围选中。
 *
 * 在 flatPaths（拉平后的可见顺序）里，从 anchor 到当前 path 之间的所有项
 * 全部加入选中。如果 anchor 不存在（还没选过），就单选当前项。
 */
export function rangeSelect(region: Region, path: string, flatPaths: string[]): void {
  const s = selection[region];
  const start = s.anchor;
  if (!start) {
    toggleSelect(region, path, false);
    return;
  }

  const startIdx = flatPaths.indexOf(start);
  const endIdx = flatPaths.indexOf(path);
  if (startIdx < 0 || endIdx < 0) {
    toggleSelect(region, path, false);
    return;
  }

  const lo = Math.min(startIdx, endIdx);
  const hi = Math.max(startIdx, endIdx);
  const next = freshSet(s.selected);
  for (let i = lo; i <= hi; i += 1) {
    next.add(flatPaths[i]);
  }

  selection[region] = { ...s, selected: next, anchor: start };

  const other = region === "recent" ? "folders" : "recent";
  clearSelection(other);
}

// ===== 全选 / 清空 =====

/** ⌘A 全选本区 */
export function selectAll(region: Region, paths: string[]): void {
  const s = selection[region];
  selection[region] = { ...s, selected: new Set(paths), anchor: paths[0] ?? null };
}

/** Esc 清空本区（如果处于批量管理模式，也一并退出） */
export function clearSelection(region: Region): void {
  const s = selection[region];
  if (s.selected.size === 0 && !s.mode) return;
  selection[region] = { mode: false, selected: new Set(), anchor: null };
}

// ===== 批量管理模式 =====

export function setMode(region: Region, on: boolean): void {
  const s = selection[region];
  selection[region] = { ...s, mode: on };
  if (!on) {
    // 退出批量管理模式时清空选中
    selection[region] = { ...selection[region], selected: new Set(), anchor: null };
  }
}

// ===== 查询 =====

export function isSelected(region: Region, path: string): boolean {
  return selection[region].selected.has(path);
}

export function selectedCount(region: Region): number {
  return selection[region].selected.size;
}
