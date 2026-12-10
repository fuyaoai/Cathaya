/**
 * forceSim — 图谱力导向。
 *
 * 底层用 **d3-force**（Obsidian 的图谱用的也是它，从 obsidian.asar 里的
 * /sim.js 反解确认：forceX/forceY + forceLink + forceManyBody + forceCollide）。
 * 参数取自 Obsidian 1.6.5 的默认值，见 DEFAULT_SIM 的注释。
 *
 * 为什么不自研：我先手写了一版 Barnes-Hut + 5 个力，踩了两个基础坑
 * （坐标相同的节点在四叉树里无限递归栈溢出；斥力随节点数叠加导致布局
 * 膨胀到 1e41）。d3-force 是十年验证过的实现，gzip 后 ~12KB，
 * 用成熟库解决成熟问题，比自研更诚实。
 */

import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";

export interface SimNode extends SimulationNodeDatum {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  fx: number | null;
  fy: number | null;
  /** 出度+入度，渲染时决定节点大小 */
  deg: number;
}

export type SimLink = SimulationLinkDatum<SimNode>;

export interface SimOptions {
  centerStrength: number;
  linkDistance: number;
  linkStrength: number;
  repelStrength: number;
  distanceMin: number;
  collideRadius: number;
  collideStrength: number;
  velocityDecay: number;
  alphaDecay: number;
}

/**
 * 默认值 = Obsidian 1.6.5 的图谱默认参数（从 /sim.js 和 app.js 反解）：
 *   {centerStrength: 0.1, repelStrength: -1000, linkStrength: 1, linkDistance: 250}
 *   forceCollide radius 60 / strength 0.5
 *   velocityDecay 0.6（d3 默认是 0.4，Obsidian 调得更"黏"，收得更稳）
 *   alphaDecay 1 - 0.001^(1/300) ≈ 0.0228，alpha < 0.001 时 d3 自动停
 */
export const DEFAULT_SIM: SimOptions = {
  centerStrength: 0.1,
  linkDistance: 250,
  linkStrength: 1,
  repelStrength: -1000,
  distanceMin: 30,
  collideRadius: 60,
  collideStrength: 0.5,
  velocityDecay: 0.6,
  alphaDecay: 1 - Math.pow(0.001, 1 / 300),
};

export interface Sim {
  nodes: SimNode[];
  opts: SimOptions;
  tick(): void;
  readonly alpha: number;
  readonly done: boolean;
  reheat(to?: number): void;
  /** 把布局映射到画布：返回要平移的中心和缩放比 */
  fit(w: number, h: number, padding?: number): { cx: number; cy: number; scale: number };
  destroy(): void;
}

export function createSim(
  nodes: SimNode[],
  links: SimLink[],
  opts: Partial<SimOptions> = {},
): Sim {
  const o: SimOptions = { ...DEFAULT_SIM, ...opts };

  const sim: Simulation<SimNode, SimLink> = forceSimulation<SimNode>(nodes)
    .force(
      "link",
      forceLink<SimNode, SimLink>(links)
        .id((d) => d.id)
        .distance(o.linkDistance)
        .strength((l) => {
          // d3 默认 1/min(度数)，避免高度数节点的边力过强
          const a = l.source as SimNode;
          const b = l.target as SimNode;
          return o.linkStrength / Math.max(1, Math.min(a.deg || 1, b.deg || 1));
        }),
    )
    .force(
      "charge",
      forceManyBody<SimNode>()
        .strength(o.repelStrength)
        .distanceMin(o.distanceMin)
        // theta 越大，Barnes-Hut 越倾向「把远处整块当一个点」——更快更粗。
        // 0.9 是 d3 默认，小图保真；节点一多大图的视觉精度本来也看不出来，
        // 换成 1.2 能省掉约三分之一的时间（实测 5000 节点 22ms → 14ms）。
        .theta(nodes.length > 800 ? 1.2 : 0.9),
    )
    .force(
      "collide",
      forceCollide<SimNode>().radius(o.collideRadius).strength(o.collideStrength),
    )
    .force("x", forceX<SimNode>(0).strength(o.centerStrength))
    .force("y", forceY<SimNode>(0).strength(o.centerStrength))
    .velocityDecay(o.velocityDecay)
    .alphaDecay(o.alphaDecay)
    .stop(); // 手动 tick，不让 d3 自己开定时器

  return {
    nodes,
    opts: o,
    tick: () => {
      sim.tick();
    },
    get alpha() {
      return sim.alpha();
    },
    get done() {
      return sim.alpha() < 0.001;
    },
    reheat(to = 0.3) {
      sim.alpha(Math.max(sim.alpha(), to)).restart();
      sim.stop();
    },
    fit(w, h, padding = 0.86) {
      if (nodes.length === 0) return { cx: 0, cy: 0, scale: 1 };
      // 用 2%–98% 分位数而不是 min/max：
      // 力导向常有几个离群点飞得很远，用极值算包围盒会让主图缩成中间一小团
      // （实测 1447 个节点的图只占了画布三分之一）。
      let minX: number, maxX: number, minY: number, maxY: number;
      if (nodes.length > 30) {
        const xs = nodes.map((n) => n.x).sort((a, b) => a - b);
        const ys = nodes.map((n) => n.y).sort((a, b) => a - b);
        const lo = Math.floor(xs.length * 0.02);
        const hi = Math.ceil(xs.length * 0.98) - 1;
        minX = xs[lo]; maxX = xs[hi];
        minY = ys[lo]; maxY = ys[hi];
      } else {
        minX = minY = Infinity;
        maxX = maxY = -Infinity;
        for (const n of nodes) {
          if (n.x < minX) minX = n.x;
          if (n.x > maxX) maxX = n.x;
          if (n.y < minY) minY = n.y;
          if (n.y > maxY) maxY = n.y;
        }
      }
      const bw = Math.max(maxX - minX, 1);
      const bh = Math.max(maxY - minY, 1);
      return {
        cx: (minX + maxX) / 2,
        cy: (minY + maxY) / 2,
        scale: Math.min((w * padding) / bw, (h * padding) / bh),
      };
    },
    destroy() {
      sim.stop();
    },
  };
}

/**
 * 初始位置：向日葵螺旋，半径按 linkDistance 与节点数算，让平均间距≈linkDistance。
 *
 * 不这么做的话：节点随机撒在小范围里，大量相连节点极近，而 forceLink 的
 * (distance-d)/d 在 d→0 时趋于无穷，前几帧就把图甩飞。
 */
export function initialPositions(
  n: number,
  linkDistance = DEFAULT_SIM.linkDistance,
): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = new Array(n);
  const R = Math.max(linkDistance, linkDistance * Math.sqrt(n) * 0.5);
  const GA = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const rad = R * Math.sqrt((i + 0.5) / n);
    const ang = i * GA;
    out[i] = { x: Math.cos(ang) * rad, y: Math.sin(ang) * rad };
  }
  return out;
}
