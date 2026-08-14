// 把文件夹树的递归结构拉平成一份按 DOM 顺序排列的数组。
//
// D4 的「⇧ 范围选中」和 §8.1 的虚拟滚动共用同一份顺序：
// 范围选需要知道"从 A 到 B 之间有哪些项"，虚拟滚动需要知道"总共多少项、第 i 项是什么"。
// 拉平后两者都从这同一个数组读。

import {
  sidebar,
  fsVersion,
  baseName,
  IGNORED_DIR_SEGMENTS,
  type DirEntry,
  type DirListing,
} from "../stores/sidebar.svelte";
import { settings } from "../stores/settings.svelte";

export type FlatRow = {
  path: string;
  name: string;
  isDir: boolean;
  depth: number;
  isTopLevel: boolean;
  /** 加载失败的目录：这一行是错误占位（path 以 __error__@ 开头） */
  error?: string;
  /** 是否符号链接（PRD §3.1.3-A ⑤） */
  isSymlink?: boolean;
  /** 链接目标（Rust canonicalize 后的真实路径） */
  linkTarget?: string | null;
  /** 链接断链（目标不存在） */
  linkBroken?: boolean;
  /** 展开时发现环（目标已在祖先链里）——这一行不展开，标 🔁 */
  linkLoop?: boolean;
  /** Finder 替身文件（只识别不解析，标「替身」） */
  isAlias?: boolean;
};

// 只显示我们能打开的文件，其余（图片、zip…）先不列，避免噪音
// 这个集合必须与 FolderTree 的过滤逻辑保持一致
export const SHOWN_EXT = new Set(["md", "markdown", "mdx", "txt", "text", "html", "htm", "pdf"]);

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
        // ancestors = 当前展开链上各目录的"真实身份"（普通目录=自身路径，
        // 链接目录=目标真实路径）。环检测靠它。
        walk(rootPath, 1, rows, new Set([rootPath]));
      }
    }
    return rows;
  });
  return () => rows;
}

function walk(
  parentPath: string,
  depth: number,
  rows: FlatRow[],
  ancestors: Set<string>,
): void {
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
    // 构建产物 / 第三方托管目录不在树里显示（node_modules、target；
    // .git / .obsidian 等以 . 开头已被 list_dir 隐藏）。不显示它们，
    // 用户展开项目文件夹时才不会被几百个编译产物刷屏。
    if (entry.is_dir && IGNORED_DIR_SEGMENTS.includes(entry.name)) continue;

    // symlink 和替身一律显示（断链的、指向非文本的、替身文件都要让用户看到
    // 并标记——它们存在于文件系统里，藏起来会让人以为文件丢了）；
    // 普通文件才按可打开扩展名过滤。
    if (!entry.is_dir && !isShownFile(entry) && !entry.is_symlink && !entry.is_alias) continue;

    const row: FlatRow = {
      path: entry.path,
      name: entry.name,
      isDir: entry.is_dir,
      depth,
      isTopLevel: false,
      isSymlink: entry.is_symlink,
      linkTarget: entry.link_target,
      linkBroken: entry.link_broken,
      isAlias: entry.is_alias,
    };
    rows.push(row);

    // 展开条件：目录 + 用户展开了 + （设置开着，或它不是链接）
    const shouldFollow = settings.followSymlinks || !entry.is_symlink;
    if (entry.is_dir && sidebar.expanded.has(entry.path) && shouldFollow) {
      // 防环（PRD §3.1.3-A ⑤）：链接的目标目录已经在祖先链里 → 环。
      // 再展开就会无限回到链上某一点，标 🔁 并停在这里。
      if (entry.is_symlink && entry.link_target && ancestors.has(entry.link_target)) {
        row.linkLoop = true;
        continue;
      }
      const nextAncestors = new Set(ancestors);
      nextAncestors.add(entry.is_symlink ? (entry.link_target ?? entry.path) : entry.path);
      walk(entry.path, depth + 1, rows, nextAncestors);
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
