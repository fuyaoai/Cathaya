import { describe, expect, it } from "vitest";
import { createSim, initialPositions, type SimNode, type SimLink } from "./forceSim";

function build(n: number, m: number) {
  let seed = 42;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const deg = new Array(n).fill(0);
  const links: SimLink[] = [];
  for (let k = 0; k < m; k++) {
    const a = Math.floor(rnd() * n);
    const b = Math.floor(rnd() * n);
    if (a === b) continue;
    links.push({ source: `n${a}`, target: `n${b}` });
    deg[a]++;
    deg[b]++;
  }
  const pos = initialPositions(n);
  const nodes: SimNode[] = Array.from({ length: n }, (_, i) => ({
    id: `n${i}`,
    x: pos[i].x,
    y: pos[i].y,
    vx: 0,
    vy: 0,
    fx: null,
    fy: null,
    deg: deg[i],
  }));
  return { nodes, links };
}

describe("forceSim", () => {
  it("收敛后坐标必须是有限数（NaN 会让画布整片空白）", () => {
    const { nodes, links } = build(300, 800);
    const sim = createSim(nodes, links);
    let steps = 0;
    while (!sim.done && steps < 600) {
      sim.tick();
      steps++;
    }
    for (const n of nodes) {
      expect(Number.isFinite(n.x)).toBe(true);
      expect(Number.isFinite(n.y)).toBe(true);
    }
  });

  it("坐标相同的一堆节点不能让四叉树栈溢出——2026-12-10 踩过", () => {
    // 全部节点初始都在原点：手写的 Barnes-Hut 会无限递归
    const n = 200;
    const nodes: SimNode[] = Array.from({ length: n }, (_, i) => ({
      id: `n${i}`,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      fx: null,
      fy: null,
      deg: 1,
    }));
    const links: SimLink[] = Array.from({ length: 300 }, (_, k) => ({
      source: `n${k % n}`,
      target: `n${(k * 7 + 3) % n}`,
    }));
    const sim = createSim(nodes, links);
    expect(() => {
      for (let i = 0; i < 50; i++) sim.tick();
    }).not.toThrow();
    for (const p of nodes) expect(Number.isFinite(p.x)).toBe(true);
  });

  it("fit 把布局装进画布，且忽略离群点", () => {
    const { nodes } = build(200, 400);
    const sim = createSim(nodes, [], {});
    for (let i = 0; i < 100; i++) sim.tick();
    // 人为塞两个离群点
    nodes[0].x = 1e6;
    nodes[1].y = -1e6;
    const f = sim.fit(1200, 800, 0.86);
    expect(f.scale).toBeGreaterThan(0);
    expect(Number.isFinite(f.scale)).toBe(true);
    expect(f.scale).toBeLessThan(1e5);
  });

  it("initialPositions 铺开且不重叠", () => {
    const pos = initialPositions(500);
    let minD = Infinity;
    for (let i = 0; i < 500; i++) {
      for (let j = i + 1; j < Math.min(500, i + 40); j++) {
        minD = Math.min(minD, Math.hypot(pos[i].x - pos[j].x, pos[i].y - pos[j].y));
      }
    }
    expect(minD).toBeGreaterThan(10);
    expect(pos).toHaveLength(500);
  });

  it("边界：0 个节点不炸", () => {
    const sim = createSim([], []);
    expect(() => sim.tick()).not.toThrow();
    const f = sim.fit(1200, 800);
    expect(f.scale).toBe(1);
  });
});
