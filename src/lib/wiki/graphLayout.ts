/**
 * 大图布局：把 n 个节点按「连通分量 + 度数」排序后铺成向日葵螺旋。
 *
 * 为什么需要这个模块：布局算法一旦炸开（包围盒变成几十万像素），
 * 画布上就是**一片空白且不报任何错**——2026-12-10 作者反馈
 * 「图谱显示 2113 个文件 · 5982 条链接，但画面是空白的」就是这个。
 * 力导向在 n=2113 时把包围盒推到 230,000px，自适应缩放算下来
 * scale=0.0020，每个节点只剩 0.01px，肉眼看不见。
 *
 * 抽成纯函数是为了能写测试守住「装得进画布」这条不变量。
 */

export interface LayoutPoint {
  i: number;
  x: number;
  y: number;
  deg: number;
}

/** 超过这个节点数就不再跑力导向，改用静态螺旋 */
export const FORCE_LIMIT = 260;

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/**
 * @param n     节点数
 * @param edges 边（节点下标对）
 * @param deg   每个节点的度数
 * @param w     画布宽（px）
 * @param h     画布高（px）
 */
export function spiralLayout(
  n: number,
  edges: ReadonlyArray<readonly [number, number]>,
  deg: ReadonlyArray<number>,
  w: number,
  h: number,
): LayoutPoint[] {
  // 并查集求连通分量
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  for (const [a, b] of edges) {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  }
  const compSize = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    compSize.set(r, (compSize.get(r) ?? 0) + 1);
  }
  // 分量按大小降序：最大的簇排螺旋最内圈
  const rank = new Map(
    [...compSize.entries()].sort((a, b) => b[1] - a[1]).map(([r], i) => [r, i]),
  );
  // 排序键：先按簇（同一簇在螺旋上连续成一段弧），簇内按度数降序（枢纽靠内）
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => {
    const ca = rank.get(find(a)) ?? 0;
    const cb = rank.get(find(b)) ?? 0;
    if (ca !== cb) return ca - cb;
    return (deg[b] ?? 0) - (deg[a] ?? 0);
  });

  const aspect = w / h;
  const half = Math.min(w, h) / 2;
  const out: LayoutPoint[] = new Array(n);
  for (let r = 0; r < n; r++) {
    const i = order[r];
    const rad = Math.sqrt((r + 0.5) / n);
    const ang = r * GOLDEN_ANGLE;
    out[i] = {
      i,
      x: Math.cos(ang) * rad * half * aspect * 0.92,
      y: Math.sin(ang) * rad * half * 0.92,
      deg: deg[i] ?? 0,
    };
  }
  return out;
}
