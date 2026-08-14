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
  /** 加载失败的目录：这一行是错误占位（path 以 __error__@ 开头） */
  error?: string;
};

// 只显示我们能打开的文本文件，其余（图片、zip…）先不列，避免噪音
// 这个集合必须与 FolderTree 的过滤逻辑保持一致
export const SHOWN_EXT = new Set(["md", "markdown", "mdx", "txt", "text"]);

/**
 * 目录树拉平的深度上限（PRD §3.1.3-A ⑤：符号链接跟随的深度上限 40 层）。
 *
 * 树的展开是"用户手动点"驱动的，天然不会自己无限递归；但符号链接目录
 * （跟随后指向祖先的环）可以让用户一层层展开到任意深，缩进无界。
 * 深度守卫是防御性的：超过上限就不再往下走。环的真正拦截（inode 去重、
 * 🔁 标记）属于符号链接跟随功能本体，见 PRD §3.1.3-A ⑤。
 */
export const MAX_TREE_DEPTH = 40;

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
  // 超过上限的层不再展开。walk 的 depth 是 parentPath 的层级（根目录子项从 1 起），
  // depth > MAX_TREE_DEPTH 意味着已经比"允许的最深层"还深一层。
  if (depth > MAX_TREE_DEPTH) return;

  const listing = sidebar.dirListings.get(parentPath);
  if (!listing) return; // 还没加载
  if (listing.error) {
    // 加载失败的目录不能当"空目录"静默处理——用户会以为里面真没东西。
    // 拉一行错误占位，让 UI 能显示「无法读取此文件夹」。
    rows.push({
      path: `__error__@${parentPath}`,
      name: "无法读取此文件夹",
      isDir: false,
      depth,
      isTopLevel: false,
      error: listing.error,
    });
    return;
  }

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
