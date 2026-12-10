import { describe, expect, it } from "vitest";
import { FORCE_LIMIT, spiralLayout } from "./graphLayout";

function bounds(pts: { x: number; y: number }[]) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { w: maxX - minX, h: maxY - minY };
}

describe("spiralLayout", () => {
  it("装得进画布——这是 2026-12-10「画面空白」bug 的回归测试", () => {
    // 作者真实规模：2113 个文件、5982 条链接
    const n = 2113;
    const edges: [number, number][] = [];
    let seed = 42;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let k = 0; k < 5982; k++) {
      const a = Math.floor(rnd() * n);
      const b = Math.floor(rnd() * n);
      if (a !== b) edges.push([a, b]);
    }
    const deg = new Array(n).fill(0);
    for (const [a, b] of edges) {
      deg[a]++;
      deg[b]++;
    }

    const W = 1200, H = 800;
    const pts = spiralLayout(n, edges, deg, W, H);
    const b = bounds(pts);

    // 旧实现在这里包围盒是 230,000px、自适应缩放 0.0020、节点 0.01px
    expect(b.w).toBeLessThanOrEqual(W);
    expect(b.h).toBeLessThanOrEqual(H);

    // 换算成屏幕像素后，节点必须看得见（半径 4.5px * scale）
    const scale = Math.min((W * 0.78) / (b.w + 120), (H * 0.78) / (b.h + 120), 2.2);
    expect(scale * 4.5).toBeGreaterThan(1.5);
  });

  it("坐标都是有限数（NaN/Infinity 会让画布整片空白）", () => {
    const n = 500;
    const edges: [number, number][] = [];
    for (let k = 0; k < 1200; k++) edges.push([k % n, (k * 7) % n]);
    const deg = new Array(n).fill(2);
    const pts = spiralLayout(n, edges, deg, 1200, 800);
    for (const p of pts) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }
  });

  it("节点不重叠（最近邻间距 > 节点直径）", () => {
    const n = 2113;
    const pts = spiralLayout(n, [], new Array(n).fill(0), 1200, 800);
    let minD = Infinity;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < Math.min(n, i + 150); j++) {
        const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
        if (d < minD) minD = d;
      }
    }
    // 节点半径 4.5，直径 9 —— 间距必须大于它才不叠
    expect(minD).toBeGreaterThan(9);
  });

  it("边界规模不炸：0 个、1 个、刚好等于阈值", () => {
    expect(spiralLayout(0, [], [], 1200, 800)).toEqual([]);
    expect(spiralLayout(1, [], [0], 1200, 800)).toHaveLength(1);
    const pts = spiralLayout(FORCE_LIMIT, [], new Array(FORCE_LIMIT).fill(0), 1200, 800);
    expect(pts).toHaveLength(FORCE_LIMIT);
    const b = bounds(pts);
    expect(b.w).toBeLessThanOrEqual(1200);
    expect(b.h).toBeLessThanOrEqual(800);
  });
});
