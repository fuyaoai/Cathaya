/// <reference lib="webworker" />
/**
 * 图谱物理的 Web Worker。
 *
 * 为什么需要它：d3-force 的一次 tick 是原子的——1447 个节点要 30ms，
 * 5000 个节点要 90ms。放在主线程上，无论怎么分片，一帧内都只能跑一步，
 * 而且跑的时候输入和内联样式都被阻塞。实测 1447 节点预热 4.5 秒、5000 节点
 * 二三十秒，用户只能干等。
 *
 * 放到 worker 里：主线程立刻能画（用初始螺旋位置），物理在后台推进，
 * 每推进一批就把新位置传回来重绘一次。视觉上是「逐渐长成」，交互全程不卡。
 *
 * 通信：位置用 Float32Array + transfer 传，零拷贝。
 * （Obsidian 用的是 SharedArrayBuffer，但那需要 COOP/COEP 响应头，
 *  Tauri 的 WebView 里不保证有，transfer 更稳。）
 */
import { createSim, initialPositions, type SimNode, type SimLink } from "./forceSim";

export interface SimRequest {
  nodes: { id: string; deg: number }[];
  links: { source: string; target: string }[];
  /** 目标步数 */
  steps: number;
  /** 节点半径，碰撞力要用 */
  collideRadius: number;
}

export interface SimProgress {
  /** 交替排列的 x,y */
  positions: Float32Array;
  alpha: number;
  done: boolean;
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (ev: MessageEvent<SimRequest>) => {
  const { nodes: rawNodes, links: rawLinks, steps, collideRadius } = ev.data;
  const n = rawNodes.length;
  if (n === 0) {
    ctx.postMessage({ positions: new Float32Array(0), alpha: 0, done: true });
    return;
  }

  const pos = initialPositions(n);
  const nodes: SimNode[] = rawNodes.map((r, i) => ({
    id: r.id,
    x: pos[i].x,
    y: pos[i].y,
    vx: 0,
    vy: 0,
    fx: null,
    fy: null,
    deg: r.deg,
  }));
  const links: SimLink[] = rawLinks.map((l) => ({ source: l.source, target: l.target }));

  const sim = createSim(nodes, links, { collideRadius });

  const flush = (done: boolean) => {
    const buf = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      buf[2 * i] = nodes[i].x;
      buf[2 * i + 1] = nodes[i].y;
    }
    const msg: SimProgress = { positions: buf, alpha: sim.alpha, done };
    ctx.postMessage(msg, [buf.buffer]);
  };

  let i = 0;
  // 每批 12 步回传一次：太少会频繁 postMessage（开销大），
  // 太多则主线程看到的变化会一跳一跳。
  const BATCH = 12;
  while (i < steps && !sim.done) {
    const stop = Math.min(i + BATCH, steps);
    while (i < stop && !sim.done) {
      sim.tick();
      i++;
    }
    flush(false);
  }
  flush(true);
};
