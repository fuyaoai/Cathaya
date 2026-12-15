// 侧边栏目录刷新的回归测试（2026-12-15）。
//
// 被测的 bug（老大实测：新建文档后「侧边栏卡一下，文件夹要关一下再开才显示」）：
//   ① invalidateDirCache 把 sidebar.dirListings 里那条也删了 → 树的子树
//      立刻空一帧（看起来卡了一下）；
//   ② 重读回来的新区目 .set() 进的是**普通 Map**，不触发响应式 →
//      树永远不重画，只能靠再点一次折叠/展开（expanded 变了才会重算）。
//
// 修法：dirListings 换成 SvelteMap；invalidateDirCache 只删 dirCache，
// 保留旧内容直到新区目回来（stale-while-revalidate）。

import { describe, expect, it, vi } from "vitest";
import { flushSync } from "svelte";

type E = {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified: number | null;
  extension: string | null;
  is_symlink: boolean;
  link_target: string | null;
  link_broken: boolean;
  is_alias: boolean;
};

const disk = new Map<string, E[]>();

function file(dir: string, name: string): E {
  return {
    name,
    path: `${dir}/${name}`,
    is_dir: false,
    size: 0,
    modified: null,
    extension: "md",
    is_symlink: false,
    link_target: null,
    link_broken: false,
    is_alias: false,
  };
}

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "list_dir") {
      const path = args?.path as string;
      return Promise.resolve({ path, entries: disk.get(path) ?? [], error: null });
    }
    return Promise.resolve(null);
  },
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
}));

import { sidebar, ensureDirLoaded, markDirty } from "./sidebar.svelte";

const ROOT = "/root";

describe("侧边栏目录刷新（新建文件后）", () => {
  it("markDirty 后重新拉到的新文件，能触发树重算（不用折叠再展开）", async () => {
    sidebar.folders = [ROOT];
    sidebar.expanded = new Set([ROOT]);
    sidebar.dirListings.clear();
    disk.set(ROOT, [file(ROOT, "a.md")]);

    await ensureDirLoaded(ROOT);

    // 模拟 FolderTree 的 $derived：读 dirListings 里这个目录的条目数
    const seen: number[] = [];
    const cleanup = $effect.root(() => {
      $effect(() => {
        seen.push(sidebar.dirListings.get(ROOT)?.entries.length ?? 0);
      });
    });
    flushSync();
    expect(seen.at(-1)).toBe(1);

    // 新建了一个文件：磁盘多了「测试.md」
    disk.set(ROOT, [file(ROOT, "a.md"), file(ROOT, "测试.md")]);
    markDirty(ROOT);

    // ① 失效瞬间，旧内容还在（不闪空）
    expect(sidebar.dirListings.get(ROOT)?.entries.length).toBe(1);

    // ② FolderTree 的 $effect 看到 fsVersion 变了会重新 ensureDirLoaded
    flushSync();
    await ensureDirLoaded(ROOT);
    flushSync();

    // ③ 新区目 set 进 SvelteMap 之后，派生值自己就变了——不需要任何折叠/展开
    expect(seen.at(-1)).toBe(2);
    expect(sidebar.dirListings.get(ROOT)?.entries.map((e) => e.name)).toEqual([
      "a.md",
      "测试.md",
    ]);
    cleanup();
  });
});
