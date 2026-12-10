// 双链索引：谁引用了谁。
//
// 数据全部来自 Rust 的一次扫描（`scan_wiki_links`）——前端不碰文件系统，
// 也不缓存 JSON 到磁盘。理由：缓存会过期，过期就会显示错的反向链接，
// 而一次扫描只要几十毫秒，没必要。
//
// 解析规则对齐 Obsidian 的常见用法：
//   · `[[笔记名]]` 按**文件名**匹配（不含路径），大小写不敏感
//   · 同名文件取扫描顺序里的第一个（Obsidian 也这样，然后给个提示）
//   · 解析不到目标的链接，仍然渲染成链接，只是标成「不存在」

import { invoke } from "@tauri-apps/api/core";

/** Rust 侧 `FileLink` 的结构 */
type RawFileLink = {
  path: string;
  name: string;
  links: string[];
};

export type WikiNode = {
  path: string;
  /** 文件名去扩展名——双链写的就是这个 */
  name: string;
  /** 已解析出来的出链（指向真实存在的文件） */
  out: string[];
  /** 解析不出来的目标名（文件还不存在） */
  broken: string[];
};

export const wiki = $state<{
  nodes: WikiNode[];
  /** 小写文件名 → 节点下标 */
  byName: Map<string, number>;
  /** 目标 path → 引用它的那些 path */
  backlinks: Map<string, Set<string>>;
  /** 当前文档里解析失败的链接目标（给编辑器渲染「不存在」样式用） */
  ready: boolean;
  scannedAt: number;
}>({
  nodes: [],
  byName: new Map(),
  backlinks: new Map(),
  ready: false,
  scannedAt: 0,
});

const key = (name: string) => name.trim().toLowerCase();

/**
 * 重扫索引。`dirs` 是侧边栏里已导入的文件夹。
 *
 * 失败不抛——索引是锦上添花，扫不出来就当没有双链，不能影响编辑。
 */
export async function rebuildWikiIndex(dirs: string[]): Promise<void> {
  if (dirs.length === 0) {
    wiki.nodes = [];
    wiki.byName = new Map();
    wiki.backlinks = new Map();
    wiki.ready = true;
    wiki.scannedAt = Date.now();
    return;
  }
  try {
    const raw = await invoke<RawFileLink[]>("scan_wiki_links", { folders: dirs });

    const byName = new Map<string, number>();
    raw.forEach((f, i) => {
      const k = key(f.name);
      if (!byName.has(k)) byName.set(k, i); // 同名只认第一个
    });

    const nodes: WikiNode[] = raw.map((f) => ({ path: f.path, name: f.name, out: [], broken: [] }));
    const backlinks = new Map<string, Set<string>>();

    raw.forEach((f, i) => {
      for (const target of f.links) {
        const idx = byName.get(key(target));
        if (idx === undefined) {
          nodes[i].broken.push(target);
          continue;
        }
        const targetPath = raw[idx].path;
        if (targetPath === f.path) continue; // 自己链自己不算
        nodes[i].out.push(targetPath);
        let set = backlinks.get(targetPath);
        if (!set) {
          set = new Set();
          backlinks.set(targetPath, set);
        }
        set.add(f.path);
      }
    });

    wiki.nodes = nodes;
    wiki.byName = byName;
    wiki.backlinks = backlinks;
    wiki.ready = true;
    wiki.scannedAt = Date.now();
  } catch (e) {
    console.warn("wiki index failed:", e);
    wiki.ready = true;
  }
}

/** 双链目标名 → 文件路径（找不到返回 null） */
export function resolveWikiTarget(name: string): string | null {
  const idx = wiki.byName.get(key(name));
  return idx === undefined ? null : wiki.nodes[idx].path;
}

/** 谁引用了这个文件 */
export function backlinksOf(path: string): WikiNode[] {
  const set = wiki.backlinks.get(path);
  if (!set) return [];
  const out: WikiNode[] = [];
  for (const p of set) {
    const n = wiki.nodes.find((x) => x.path === p);
    if (n) out.push(n);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** 这个文件链到了谁（用于图谱） */
export function outlinksOf(path: string): WikiNode[] {
  const n = wiki.nodes.find((x) => x.path === path);
  if (!n) return [];
  return n.out
    .map((p) => wiki.nodes.find((x) => x.path === p))
    .filter((x): x is WikiNode => !!x);
}
