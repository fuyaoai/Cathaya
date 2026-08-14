// 选中态模型的单元测试。
//
// 覆盖：
// - 单选 / 加选 / 反选
// - ⇧ 范围选中
// - ⌘A 全选 / Esc 清空
// - 跨区独立（点击 A 区清空 B 区）
// - 批量管理模式切换

import { describe, expect, it, beforeEach } from "vitest";
import {
  selection,
  toggleSelect,
  rangeSelect,
  selectAll,
  clearSelection,
  setMode,
  isSelected,
  selectedCount,
} from "./selection.svelte";

describe("selection", () => {
  beforeEach(() => {
    selection.recent = { mode: false, selected: new Set(), anchor: null };
    selection.folders = { mode: false, selected: new Set(), anchor: null };
  });

  it("单选：点击一项只选它", () => {
    toggleSelect("recent", "/a.md", false);
    expect(isSelected("recent", "/a.md")).toBe(true);
    expect(selectedCount("recent")).toBe(1);
  });

  it("单选：点击另一项会替换", () => {
    toggleSelect("recent", "/a.md", false);
    toggleSelect("recent", "/b.md", false);
    expect(isSelected("recent", "/a.md")).toBe(false);
    expect(isSelected("recent", "/b.md")).toBe(true);
  });

  it("加选：⌘+点击 toggle", () => {
    toggleSelect("recent", "/a.md", false);
    toggleSelect("recent", "/b.md", true);
    expect(selectedCount("recent")).toBe(2);
    toggleSelect("recent", "/a.md", true);
    expect(selectedCount("recent")).toBe(1);
    expect(isSelected("recent", "/b.md")).toBe(true);
  });

  it("⇧ 范围选中", () => {
    const paths = ["/a.md", "/b.md", "/c.md", "/d.md", "/e.md"];
    toggleSelect("recent", "/b.md", false); // anchor = /b.md
    rangeSelect("recent", "/d.md", paths);
    expect(selection.recent.selected.has("/b.md")).toBe(true);
    expect(selection.recent.selected.has("/c.md")).toBe(true);
    expect(selection.recent.selected.has("/d.md")).toBe(true);
    expect(selection.recent.selected.has("/a.md")).toBe(false);
    expect(selection.recent.selected.has("/e.md")).toBe(false);
  });

  it("⇧ 范围选中反向", () => {
    const paths = ["/a.md", "/b.md", "/c.md", "/d.md", "/e.md"];
    toggleSelect("recent", "/d.md", false);
    rangeSelect("recent", "/b.md", paths);
    expect(selectedCount("recent")).toBe(3); // b, c, d
  });

  it("⌘A 全选", () => {
    const paths = ["/a.md", "/b.md", "/c.md"];
    selectAll("recent", paths);
    expect(selectedCount("recent")).toBe(3);
  });

  it("Esc 清空", () => {
    toggleSelect("recent", "/a.md", false);
    toggleSelect("recent", "/b.md", true);
    clearSelection("recent");
    expect(selectedCount("recent")).toBe(0);
  });

  it("跨区独立：点击 folders 区清空 recent 区", () => {
    toggleSelect("recent", "/a.md", false);
    toggleSelect("folders", "/x.md", false);
    expect(isSelected("recent", "/a.md")).toBe(false);
    expect(isSelected("folders", "/x.md")).toBe(true);
  });

  it("批量管理模式：进入保留选中，退出清空", () => {
    toggleSelect("recent", "/a.md", false);
    setMode("recent", true);
    expect(selection.recent.mode).toBe(true);
    expect(isSelected("recent", "/a.md")).toBe(true);

    setMode("recent", false);
    expect(selection.recent.mode).toBe(false);
    expect(selectedCount("recent")).toBe(0);
  });

  it("clearSelection 退出批量管理模式", () => {
    setMode("recent", true);
    toggleSelect("recent", "/a.md", false);
    clearSelection("recent");
    expect(selection.recent.mode).toBe(false);
    expect(selectedCount("recent")).toBe(0);
  });
});
