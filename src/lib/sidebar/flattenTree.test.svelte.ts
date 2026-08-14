// 拉平文件夹树的单元测试。
//
// 覆盖：
// - 顶层目录展开/折叠
// - 嵌套目录递归拉平
// - 文件扩展名过滤与 SHOWN_EXT 一致
// - 新建占位行插入位置

import { describe, expect, it, beforeEach } from "vitest";
import { flushSync } from "svelte";

import { sidebar, fsVersion, type DirListing } from "../stores/sidebar.svelte";
import {
  useFlatFolders,
  insertCreatingRow,
  MAX_TREE_DEPTH,
  type FlatRow,
} from "./flattenTree.svelte";

describe("useFlatFolders", () => {
  function reset() {
    sidebar.folders = [];
    sidebar.expanded = new Set();
    sidebar.dirListings = new Map();
    fsVersion.n += 1;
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
      entries: [{ name: "a.md", path: "/proj/a.md", is_dir: false, size: 1, modified: null, extension: "md" }],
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
        { name: "src", path: "/proj/src", is_dir: true, size: 0, modified: null, extension: null },
        { name: "readme.md", path: "/proj/readme.md", is_dir: false, size: 1, modified: null, extension: "md" },
      ],
      error: null,
    });
    setListing("/proj/src", {
      path: "/proj/src",
      entries: [
        { name: "main.md", path: "/proj/src/main.md", is_dir: false, size: 1, modified: null, extension: "md" },
      ],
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
        { name: "a.md", path: "/proj/a.md", is_dir: false, size: 1, modified: null, extension: "md" },
        { name: "b.png", path: "/proj/b.png", is_dir: false, size: 1, modified: null, extension: "png" },
        { name: "c.txt", path: "/proj/c.txt", is_dir: false, size: 1, modified: null, extension: "txt" },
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
      entries: [
        { name: "broken", path: "/proj/broken", is_dir: true, size: 0, modified: null, extension: null },
      ],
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
        entries: [
          { name: `d${i}`, path: cur, is_dir: true, size: 0, modified: null, extension: null },
        ],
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
