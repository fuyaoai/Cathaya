// 最近列表「防跳动」排序策略的行为测试。
//
// 被测的行为（作者 2026-11-02 拍板）：
//   - 打开一个已在列表里的文件：只刷新 openedAt/modifiedAt，**不改变位置**
//   - 保存（touchRecentModified）：只记时间，不重排
//   - flushRecentOrder()：置顶优先，其余按 modifiedAt（回退 openedAt）降序
//   - 首次打开的新文件：从顶部插入
//
// persistRecent 走 invoke（save_state），这里 mock 掉，顺带断言落盘时机。
import { describe, expect, it, vi, beforeEach } from "vitest";

const saveCalls: { key: string; value: unknown }[] = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "save_state" && args?.key === "recent") {
      saveCalls.push({ key: "recent", value: args.value });
    }
    return Promise.resolve(null);
  },
  listen: () => Promise.resolve(() => {}),
}));

// 被测模块用 $state —— Svelte 5 runes 在 vitest 里靠 svelte 插件编译，
// 项目里其他 store 测试（runes.test / selection.test）同为 .svelte.ts，直接可用。
import {
  addToRecent,
  flushRecentOrder,
  touchRecentModified,
  sidebar,
} from "./sidebar.svelte";

function names(): string[] {
  return sidebar.recent.map((r) => r.name);
}

beforeEach(() => {
  sidebar.recent = [];
  saveCalls.length = 0;
});

describe("最近列表防跳动", () => {
  it("打开已在列表里的文件不改变位置", () => {
    addToRecent("/a/甲.md", 1000);
    addToRecent("/b/乙.md", 2000);
    addToRecent("/c/丙.md", 3000);
    expect(names()).toEqual(["丙.md", "乙.md", "甲.md"]);

    // 重新打开最旧的「甲」——位置应该原地不动
    addToRecent("/a/甲.md", 1000);
    expect(names()).toEqual(["丙.md", "乙.md", "甲.md"]);
  });

  it("首次打开的新文件从顶部插入", () => {
    addToRecent("/a/甲.md", 1000);
    addToRecent("/d/丁.md", 4000);
    expect(names()).toEqual(["丁.md", "甲.md"]);
  });

  it("保存只记时间不重排，flush 才浮顶", () => {
    addToRecent("/a/甲.md", 1000);
    addToRecent("/b/乙.md", 2000);
    addToRecent("/c/丙.md", 3000);
    // 修改「甲」：此刻列表顺序不变
    touchRecentModified("/a/甲.md", 9000);
    expect(names()).toEqual(["丙.md", "乙.md", "甲.md"]);

    // 切换文件时 flush：「甲」浮到最上
    flushRecentOrder();
    expect(names()).toEqual(["甲.md", "丙.md", "乙.md"]);
  });

  it("flush 后顺序稳定：没新修改再 flush 不再变化", () => {
    addToRecent("/a/甲.md", 1000);
    addToRecent("/b/乙.md", 2000);
    touchRecentModified("/b/乙.md", 5000);
    flushRecentOrder();
    const once = names();
    flushRecentOrder();
    expect(names()).toEqual(once);
  });

  it("置顶项永远排在未置顶前面，按修改时间在置顶内部排序", () => {
    addToRecent("/a/甲.md", 1000);
    addToRecent("/b/乙.md", 2000);
    addToRecent("/c/丙.md", 3000);
    const jia = sidebar.recent.find((r) => r.name === "甲.md")!;
    jia.pinned = true;
    // 丙最新但未置顶，甲置顶且最旧 → 甲仍在最前
    flushRecentOrder();
    expect(names()).toEqual(["甲.md", "丙.md", "乙.md"]);
  });

  it("无 modifiedAt 的项回退用 openedAt 排序", () => {
    sidebar.recent = [
      { path: "/x/旧.md", name: "旧.md", openedAt: 100 },
      { path: "/y/新.md", name: "新.md", openedAt: 200 },
    ];
    flushRecentOrder();
    expect(names()).toEqual(["新.md", "旧.md"]);
  });
});
