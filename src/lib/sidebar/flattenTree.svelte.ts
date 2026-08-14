// 把文件夹树的递归结构拉平成一份按 DOM 顺序排列的数组。
//
// D4 的「⇧ 范围选中」和 §8.1 的虚拟滚动共用同一份顺序：
// 范围选需要知道"从 A 到 B 之间有哪些项"，虚拟滚动需要知道"总共多少项、第 i 项是什么"。
// 拉平后两者都从这同一个数组读。

import { sidebar, fsVersion, baseName, type DirEntry, type DirListing } from "../stores/sidebar.svelte";

export type FlatRow = {
  path: string;
  name: string;
  isDir: boolean;
  depth: number;
  isTopLevel: boolean;
};

// 只显示我们能打开的文本文件，其余（图片、zip…）先不列，避免噪音
// 这个集合必须与 FolderTree 的过滤逻辑保持一致
export const SHOWN_EXT = new Set(["md", "markdown", "mdx", "txt", "text"]);

export function isShownFile(entry: DirEntry): boolean {
  return entry.extension !== null && SHOWN_EXT.has(entry.extension);
}

/**
 * 返回一个 getter，每次调用都给出当前可见的文件夹区拉平列表。
 *
 * 依赖：sidebar.folders / sidebar.expanded / sidebar.dirListings / fsVersion.n
 * 任何展开状态变化、目录内容变化、文件操作都会让 derived 自动重算。
 */
export function useFlatFolders(): () => FlatRow[] {
  const rows = $derived.by(() => {
    // 建立依赖：fsVersion.n 在文件操作后 ++，必须读它才能让 derived 重新求值
    void fsVersion.n;

    const rows: FlatRow[] = [];
    for (const rootPath of sidebar.folders) {
      rows.push({
        path: rootPath,
        name: baseName(rootPath),
        isDir: true,
        depth: 0,
        isTopLevel: true,
      });
      if (sidebar.expanded.has(rootPath)) {
        walk(rootPath, 1, rows);
      }
    }
    return rows;
  });
  return () => rows;
}

function walk(parentPath: string, depth: number, rows: FlatRow[]): void {
  const listing = sidebar.dirListings.get(parentPath);
  if (!listing) return; // 还没加载
  if (listing.error) return;

  for (const entry of listing.entries) {
    if (!entry.is_dir && !isShownFile(entry)) continue;

    rows.push({
      path: entry.path,
      name: entry.name,
      isDir: entry.is_dir,
      depth,
      isTopLevel: false,
    });

    if (entry.is_dir && sidebar.expanded.has(entry.path)) {
      walk(entry.path, depth + 1, rows);
    }
  }
}

/**
 * 在某条父目录行之后插入"正在新建"的占位行。
 * 虚拟滚动需要完整的 items 数组，所以新建输入框也必须作为一个 item。
 */
export function insertCreatingRow(
  rows: FlatRow[],
  creating: { parent: string; type: "file" | "dir" } | null,
): FlatRow[] {
  if (!creating) return rows;
  const idx = rows.findIndex((r) => r.path === creating.parent);
  if (idx < 0) return rows;
  const placeholder: FlatRow = {
    path: `__creating__@${creating.parent}`,
    name: creating.type === "dir" ? "新文件夹" : "新文件",
    isDir: creating.type === "dir",
    depth: rows[idx].depth,
    isTopLevel: false,
  };
  const next = [...rows];
  next.splice(idx + 1, 0, placeholder);
  return next;
}
