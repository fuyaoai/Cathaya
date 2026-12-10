import { describe, expect, it } from "vitest";
import {
  clusterKeyOf,
  clusterLabel,
  layoutClusters,
  placeInCluster,
} from "./clusterLayout";

describe("layoutClusters", () => {
  it("主星在原点，卫星不压在主星身上", () => {
    const { boxes } = layoutClusters([
      { key: "a", label: "a", size: 900 },
      { key: "b", label: "b", size: 400 },
      { key: "c", label: "c", size: 300 },
      { key: "d", label: "d", size: 50 },
    ]);
    expect(boxes[0].cx).toBe(0);
    expect(boxes[0].cy).toBe(0);
    expect(boxes[0].key).toBe("a"); // 最大的在中间
    // 两两圆盘不重叠
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const d = Math.hypot(boxes[i].cx - boxes[j].cx, boxes[i].cy - boxes[j].cy);
        expect(d).toBeGreaterThan(boxes[i].r + boxes[j].r * 0.9);
      }
    }
  });

  it("圆盘半径按节点数开根号——面积正比于文件数", () => {
    const { boxes } = layoutClusters([
      { key: "a", label: "a", size: 400 },
      { key: "b", label: "b", size: 100 },
    ]);
    // b 的节点数是 a 的 1/4，半径应是 1/2
    expect(boxes[1].r / boxes[0].r).toBeCloseTo(0.5, 1);
  });

  it("很多小集群不会挤成一坨（环形分环）", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      key: `k${i}`,
      label: `k${i}`,
      size: i === 0 ? 900 : 30,
    }));
    const { boxes } = layoutClusters(many);
    expect(boxes).toHaveLength(40);
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const d = Math.hypot(boxes[i].cx - boxes[j].cx, boxes[i].cy - boxes[j].cy);
        expect(d).toBeGreaterThan((boxes[i].r + boxes[j].r) * 0.85);
      }
    }
  });

  it("边界：0 个和 1 个集群不炸", () => {
    expect(layoutClusters([]).boxes).toEqual([]);
    const one = layoutClusters([{ key: "a", label: "a", size: 10 }]);
    expect(one.boxes).toHaveLength(1);
    expect(one.boxes[0].r).toBeGreaterThan(0);
  });
});

describe("placeInCluster", () => {
  it("节点全在圆盘里，且不重叠", () => {
    const box = { key: "a", label: "a", cx: 100, cy: 50, r: 300, size: 500 };
    const idx = Array.from({ length: 500 }, (_, i) => i);
    const deg = Array.from({ length: 500 }, (_, i) => (i * 7) % 13);
    const pos = placeInCluster(box, idx, deg);
    expect(pos.size).toBe(500);
    for (const p of pos.values()) {
      const d = Math.hypot(p.x - box.cx, p.y - box.cy);
      expect(d).toBeLessThanOrEqual(box.r);
    }
    let minD = Infinity;
    for (let i = 0; i < 500; i++) {
      for (let j = i + 1; j < Math.min(500, i + 30); j++) {
        const a = pos.get(i)!;
        const b = pos.get(j)!;
        minD = Math.min(minD, Math.hypot(a.x - b.x, a.y - b.y));
      }
    }
    expect(minD).toBeGreaterThan(1);
  });

  it("度数高的靠中心", () => {
    const box = { key: "a", label: "a", cx: 0, cy: 0, r: 200, size: 3 };
    // 节点 0 度数最高
    const pos = placeInCluster(box, [0, 1, 2], [10, 5, 1]);
    const d0 = Math.hypot(pos.get(0)!.x, pos.get(0)!.y);
    const d2 = Math.hypot(pos.get(2)!.x, pos.get(2)!.y);
    expect(d0).toBeLessThan(d2);
  });
});

describe("clusterKeyOf", () => {
  const roots = ["/Users/me/vault"];
  it("按导入根下的顶层文件夹分组", () => {
    expect(clusterKeyOf("/Users/me/vault/notes/a.md", roots)).toBe("/Users/me/vault/notes");
    expect(clusterKeyOf("/Users/me/vault/notes/sub/b.md", roots)).toBe("/Users/me/vault/notes");
    expect(clusterKeyOf("/Users/me/vault/clippings/c.md", roots)).toBe("/Users/me/vault/clippings");
  });
  it("直接躺在根目录的文件归到根本身", () => {
    expect(clusterKeyOf("/Users/me/vault/a.md", roots)).toBe("/Users/me/vault");
  });
  it("不在任何根下的归到「其他」", () => {
    expect(clusterKeyOf("/tmp/x.md", roots)).toBe("__other__");
  });
  it("clusterLabel 取最后一段", () => {
    expect(clusterLabel("/Users/me/vault/notes")).toBe("notes");
    expect(clusterLabel("__other__")).toBe("其他");
  });
});
