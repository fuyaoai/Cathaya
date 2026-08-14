// 拉平文件夹树的单元测试。
//
// 覆盖：
// - 顶层目录展开/折叠
// - 嵌套目录递归拉平
// - 文件扩展名过滤与 SHOWN_EXT 一致
// - 新建占位行插入位置

import { describe, expect, it, beforeEach } from "vitest";
import { flushSync } from "svelte";

import { sidebar, fsVersion, type DirEntry, type DirListing } from "../stores/sidebar.svelte";
import { settings } from "../stores/settings.svelte";
import {
  useFlatFolders,
  insertCreatingRow,
  MAX_TREE_DEPTH,
  type FlatRow,
} from "./flattenTree.svelte";

/** 构造一条 DirEntry，未给出的字段用默认值（避免每个测试写一堆样板） */
function entry(name: string, path: string, opts: Partial<DirEntry> = {}): DirEntry {
  return {
    name,
    path,
    is_dir: false,
    size: 0,
    modified: null,
    extension: null,
    is_symlink: false,
    link_target: null,
    link_broken: false,
    is_alias: false,
    ...opts,
  };
}

describe("useFlatFolders", () => {
  function reset() {
    sidebar.folders = [];
    sidebar.expanded = new Set();
    sidebar.dirListings = new Map();
    fsVersion.n += 1;
    settings.followSymlinks = true;
  }

  beforeEach(reset);

  function capture(): FlatRow[] {
    let rows: FlatRow[] = [];
    const cleanup = $effect.root(() => {
      const getRows = useFlatFolders();
      $effect(() => {
        rows = getRows();
      });
    });
    flushSync();
    cleanup();
    return rows;
  }

  function setListing(path: string, listing: DirListing) {
    sidebar.dirListings.set(path, listing);
    fsVersion.n += 1;
  }

  it("返回顶层目录行", () => {
    sidebar.folders = ["/proj"];
    sidebar.expanded.add("/proj");
    setListing("/proj", { path: "/proj", entries: [], error: null });

    const rows = capture();
    expect(rows).toEqual([
      { path: "/proj", name: "proj", isDir: true, depth: 0, isTopLevel: true },
    ]);
  });

  it("折叠时不显示子项", () => {
    sidebar.folders = ["/proj"];
    // 不加入 expanded
    setListing("/proj", {
      path: "/proj",
      entries: [entry("a.md", "/proj/a.md", { size: 1, extension: "md" })],
      error: null,
    });

    const rows = capture();
    expect(rows).toHaveLength(1);
    expect(rows[0].isTopLevel).toBe(true);
  });

  it("递归展开嵌套目录", () => {
    sidebar.folders = ["/proj"];
    sidebar.expanded.add("/proj");
    sidebar.expanded.add("/proj/src");
    setListing("/proj", {
      path: "/proj",
      entries: [
        entry("src", "/proj/src", { is_dir: true }),
        entry("readme.md", "/proj/readme.md", { size: 1, extension: "md" }),
      ],
      error: null,
    });
    setListing("/proj/src", {
      path: "/proj/src",
      entries: [entry("main.md", "/proj/src/main.md", { size: 1, extension: "md" })],
      error: null,
    });

    const rows = capture();
    expect(rows.map((r) => ({ path: r.path, depth: r.depth, isDir: r.isDir }))).toEqual([
      { path: "/proj", depth: 0, isDir: true },
      { path: "/proj/src", depth: 1, isDir: true },
      { path: "/proj/src/main.md", depth: 2, isDir: false },
      { path: "/proj/readme.md", depth: 1, isDir: false },
    ]);
  });

  it("按 SHOWN_EXT 过滤文件", () => {
    sidebar.folders = ["/proj"];
    sidebar.expanded.add("/proj");
    setListing("/proj", {
      path: "/proj",
      entries: [
        entry("a.md", "/proj/a.md", { size: 1, extension: "md" }),
        entry("b.png", "/proj/b.png", { size: 1, extension: "png" }),
        entry("c.txt", "/proj/c.txt", { size: 1, extension: "txt" }),
      ],
      error: null,
    });

    const rows = capture();
    const files = rows.filter((r) => !r.isDir).map((r) => r.name);
    expect(files).toEqual(["a.md", "c.txt"]);
  });

  it("目录 listing 未加载时不卡死", () => {
    sidebar.folders = ["/proj"];
    sidebar.expanded.add("/proj");
    // 故意不写 dirListings

    const rows = capture();
    expect(rows).toEqual([
      { path: "/proj", name: "proj", isDir: true, depth: 0, isTopLevel: true },
    ]);
  });

  it("加载失败的目录拉出错误占位行", () => {
    sidebar.folders = ["/proj"];
    sidebar.expanded.add("/proj");
    sidebar.expanded.add("/proj/broken");
    setListing("/proj", {
      path: "/proj",
      entries: [entry("broken", "/proj/broken", { is_dir: true })],
      error: null,
    });
    setListing("/proj/broken", {
      path: "/proj/broken",
      entries: [],
      error: "Failed to read dir: 权限不足",
    });

    const rows = capture();
    const errRow = rows.find((r) => r.path.startsWith("__error__@"));
    expect(errRow).toBeDefined();
    expect(errRow?.error).toContain("权限不足");
    expect(errRow?.depth).toBe(2);
    // 错误占位行不是目录、不可选中/展开
    expect(errRow?.isDir).toBe(false);
    expect(errRow?.isTopLevel).toBe(false);
  });

  it("超过 MAX_TREE_DEPTH 的层不再展开", () => {
    sidebar.folders = ["/proj"];
    sidebar.expanded.add("/proj");
    // 造一条 45 层的目录链（模拟符号链接环层层展开的场景）
    let prev = "/proj";
    for (let i = 1; i <= MAX_TREE_DEPTH + 5; i++) {
      const cur = `${prev}/d${i}`;
      sidebar.expanded.add(cur);
      setListing(prev, {
        path: prev,
        entries: [entry(`d${i}`, cur, { is_dir: true })],
        error: null,
      });
      prev = cur;
    }

    const rows = capture();
    // 顶层 + MAX_TREE_DEPTH 层子目录；第 MAX_TREE_DEPTH+1 层及以下不再展开
    expect(rows.length).toBe(1 + MAX_TREE_DEPTH);
    // 最深一层的路径应该是 d40（depth = 40）
    const last = rows[rows.length - 1];
    expect(last.name).toBe(`d${MAX_TREE_DEPTH}`);
    expect(last.depth).toBe(MAX_TREE_DEPTH);
  });

  it("符号链接目录带标记，展开时目标在祖先链 → linkLoop 不再展开", () => {
    sidebar.folders = ["/proj"];
    sidebar.expanded.add("/proj");
    sidebar.expanded.add("/proj/loop"); // 用户展开了这个链接
    setListing("/proj", {
      path: "/proj",
      entries: [
        // loop → /proj（指向祖先）→ 环
        entry("loop", "/proj/loop", {
          is_dir: true,
          is_symlink: true,
          link_target: "/proj",
        }),
      ],
      error: null,
    });

    const rows = capture();
    expect(rows).toHaveLength(2); // 顶层 + loop 行，环不再往下展开
    const loopRow = rows.find((r) => r.path === "/proj/loop");
    expect(loopRow?.isSymlink).toBe(true);
    expect(loopRow?.linkTarget).toBe("/proj");
    expect(loopRow?.linkLoop).toBe(true);
  });

  it("断链链接带 linkBroken 标记", () => {
    sidebar.folders = ["/proj"];
    sidebar.expanded.add("/proj");
    setListing("/proj", {
      path: "/proj",
      entries: [
        entry("断链", "/proj/断链", { is_symlink: true, link_broken: true }),
      ],
      error: null,
    });

    const rows = capture();
    const broken = rows.find((r) => r.path === "/proj/断链");
    expect(broken?.isSymlink).toBe(true);
    expect(broken?.linkBroken).toBe(true);
    // 断链当文件处理：不可展开、isDir false
    expect(broken?.isDir).toBe(false);
  });

  it("关闭跟随符号链接时，链接目录不展开", () => {
    settings.followSymlinks = false;
    sidebar.folders = ["/proj"];
    sidebar.expanded.add("/proj");
    sidebar.expanded.add("/proj/链接");
    setListing("/proj", {
      path: "/proj",
      entries: [
        // 指向一个不在祖先链里的目录（不是环，只是被开关挡着）
        entry("链接", "/proj/链接", {
          is_dir: true,
          is_symlink: true,
          link_target: "/其他/目标",
        }),
      ],
      error: null,
    });

    const rows = capture();
    expect(rows).toHaveLength(2); // 顶层 + 链接行，链接目录没展开
    const linkRow = rows.find((r) => r.path === "/proj/链接");
    expect(linkRow?.isSymlink).toBe(true);
    expect(linkRow?.linkLoop).toBeUndefined(); // 不是环，只是不跟随
    expect(linkRow?.linkBroken).toBeFalsy();
  });

  it("Finder 替身文件放行显示并带 isAlias 标记（普通非文本仍过滤）", () => {
    sidebar.folders = ["/proj"];
    sidebar.expanded.add("/proj");
    setListing("/proj", {
      path: "/proj",
      entries: [
        entry("目标 替身.alias", "/proj/目标 替身.alias", { is_alias: true }),
        entry("普通.png", "/proj/普通.png", { extension: "png" }),
      ],
      error: null,
    });

    const rows = capture();
    const alias = rows.find((r) => r.path === "/proj/目标 替身.alias");
    expect(alias).toBeDefined();
    expect(alias?.isAlias).toBe(true);
    // 替身不是符号链接
    expect(alias?.isSymlink).toBeFalsy();
    // 普通 png 还是被过滤（只有替身放行）
    expect(rows.find((r) => r.path === "/proj/普通.png")).toBeUndefined();
  });

  it("构建产物目录（node_modules / target）不在树里显示", () => {
    sidebar.folders = ["/proj"];
    sidebar.expanded.add("/proj");
    sidebar.expanded.add("/proj/target"); // 即使被展开也不显示
    setListing("/proj", {
      path: "/proj",
      entries: [
        entry("target", "/proj/target", { is_dir: true }),
        entry("node_modules", "/proj/node_modules", { is_dir: true }),
        entry("src", "/proj/src", { is_dir: true }),
        entry("readme.md", "/proj/readme.md", { extension: "md" }),
      ],
      error: null,
    });

    const rows = capture();
    expect(rows.find((r) => r.path === "/proj/target")).toBeUndefined();
    expect(rows.find((r) => r.path === "/proj/node_modules")).toBeUndefined();
    // 正常目录和文件不受影响
    expect(rows.find((r) => r.path === "/proj/src")).toBeDefined();
    expect(rows.find((r) => r.path === "/proj/readme.md")).toBeDefined();
  });
});

describe("insertCreatingRow", () => {
  it("在父目录行后插入新建占位行", () => {
    const rows: FlatRow[] = [
      { path: "/proj", name: "proj", isDir: true, depth: 0, isTopLevel: true },
      { path: "/proj/a.md", name: "a.md", isDir: false, depth: 1, isTopLevel: false },
    ];
    const next = insertCreatingRow(rows, { parent: "/proj", type: "file" });
    expect(next).toHaveLength(3);
    expect(next[1].path.startsWith("__creating__@")).toBe(true);
    expect(next[1].depth).toBe(0);
  });

  it("找不到父目录时不插入", () => {
    const rows: FlatRow[] = [
      { path: "/proj", name: "proj", isDir: true, depth: 0, isTopLevel: true },
    ];
    const next = insertCreatingRow(rows, { parent: "/other", type: "file" });
    expect(next).toHaveLength(1);
  });
});
