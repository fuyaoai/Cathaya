/**
 * clusterLayout — 「文件夹即星球」的图谱布局。
 *
 * 需求来自作者（2026-12-10）：
 *   · 每个导入的文件夹是一颗星球（一个集群），同文件夹的文件天然靠得近
 *   · 少数跨文件夹的双链，把线连过去就行
 *   · 最近打开的文件算一个集群（散落的、没正式导入的），也自然聚在一起
 *
 * 为什么不用纯力导向：纯力导向只认链接。没有双链的文件在它眼里是孤点，
 * 会被斥力推到天边；作者实际导入的 4691 个文件里只有 1887 个含双链，
 * 剩下 2800 个会被吹散成一圈灰尘，整个图看着「空的」。
 *
 * 做法（两段式）：
 *   1. **集群级**：每个集群一个圆盘，位置固定——按「树形」摆：
 *      主文件夹（节点最多）在中间，其他文件夹绕着它，文件少的靠外。
 *      集群之间留缝，所以「星球」的边界是清楚的。
 *   2. **节点级**：集群内部用向日葵螺旋铺满圆盘，按度数排序（枢纽靠内）。
 *      不跑物理，一次算完，O(n log n)。
 *
 * 好处：打开即静止（不用等收敛），节点数再多也铺得满、不重叠。
 */

export interface ClusterInput {
  /** 集群标识（文件夹路径） */
  key: string;
  /** 显示名 */
  label: string;
  /** 这个集群里的节点数 */
  size: number;
}

export interface ClusterBox {
  key: string;
  label: string;
  /** 集群中心（世界坐标） */
  cx: number;
  cy: number;
  /** 集群圆盘半径 */
  r: number;
  /** 节点数 */
  size: number;
}

export interface PlacedCluster {
  boxes: ClusterBox[];
  /** 世界坐标里整个布局的包围盒 */
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

/**
 * 把集群摆成「主星在中间、卫星绕行」的布局。
 *
 * @param clusters 集群列表（任意顺序，内部会按大小排序）
 * @param maxR     单个集群圆盘的最大半径（世界坐标）
 */
export function layoutClusters(clusters: ClusterInput[], maxR = 320): PlacedCluster {
  const sorted = [...clusters].sort((a, b) => b.size - a.size);
  if (sorted.length === 0) {
    return { boxes: [], bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 } };
  }

  // 圆盘半径 ∝ sqrt(size)，最大的那颗封顶 maxR，其余按比例。
  // 面积正比于节点数 → 密度处处相同，所以「星球大小」= 文件多少。
  const biggest = sorted[0].size;
  const boxes: ClusterBox[] = [];

  // 主星放原点
  const main = sorted[0];
  const mainR = Math.max(40, maxR * Math.sqrt(main.size / biggest));
  boxes.push({ key: main.key, label: main.label, cx: 0, cy: 0, r: mainR, size: main.size });

  // 卫星：绕主星排成同心环。每环能放几个由「主星周长 / 卫星直径」决定，
  // 放满就开下一环。这样小文件夹不会挤在大文件夹身上。
  const GOLDEN = Math.PI * (3 - Math.sqrt(5));
  let ringStart = 1; // 还没摆的最小下标
  let ring = 0;
  // 上一环里最大的卫星半径——下一环必须排在它外面，否则会压上去
  let prevRingMaxR = mainR;
  while (ringStart < sorted.length) {
    const biggestInRing = Math.max(40, maxR * Math.sqrt(sorted[ringStart].size / biggest));
    // 环半径 = 上一环外沿 + 这一环最大卫星的半径 + 留缝
    // （第一版写成 mainR*1.35 + ring*maxR*0.95，没把卫星自己的半径算进去，
    //   测试抓到卫星和主星重叠了 12 个单位）
    const ringR = prevRingMaxR + biggestInRing * 1.25;
    const capacity = Math.max(1, Math.floor((2 * Math.PI * ringR) / (biggestInRing * 2.5)));
    const take = Math.min(capacity, sorted.length - ringStart);
    for (let i = 0; i < take; i++) {
      const c = sorted[ringStart + i];
      const r = Math.max(40, maxR * Math.sqrt(c.size / biggest));
      const ang = (i / take) * Math.PI * 2 + ring * GOLDEN;
      // 椭圆一点，贴合宽屏
      boxes.push({
        key: c.key,
        label: c.label,
        cx: Math.cos(ang) * ringR,
        cy: Math.sin(ang) * ringR,
        r,
        size: c.size,
      });
    }
    prevRingMaxR = ringR + biggestInRing;
    ringStart += take;
    ring++;
  }

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const b of boxes) {
    if (b.cx - b.r < minX) minX = b.cx - b.r;
    if (b.cx + b.r > maxX) maxX = b.cx + b.r;
    if (b.cy - b.r < minY) minY = b.cy - b.r;
    if (b.cy + b.r > maxY) maxY = b.cy + b.r;
  }
  return { boxes, bounds: { minX, minY, maxX, maxY } };
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/**
 * 在集群圆盘内部铺节点：向日葵螺旋，按度数降序（枢纽靠中心）。
 *
 * @param box      集群的圆盘
 * @param indices  这个集群里的节点下标
 * @param deg      所有节点的度数（按全局下标取）
 * @param spread   铺开的比例（<1 留边，给标签留位置）
 * @returns Map<节点下标, {x,y}>
 */
export function placeInCluster(
  box: ClusterBox,
  indices: number[],
  deg: ReadonlyArray<number>,
  spread = 0.86,
): Map<number, { x: number; y: number }> {
  const out = new Map<number, { x: number; y: number }>();
  const n = indices.length;
  if (n === 0) return out;
  const order = [...indices].sort((a, b) => (deg[b] ?? 0) - (deg[a] ?? 0));
  const R = box.r * spread;
  for (let r = 0; r < n; r++) {
    const i = order[r];
    const rad = Math.sqrt((r + 0.5) / n);
    const ang = r * GOLDEN_ANGLE;
    out.set(i, {
      x: box.cx + Math.cos(ang) * rad * R,
      y: box.cy + Math.sin(ang) * rad * R,
    });
  }
  return out;
}

/**
 * 集群标识：取「相对导入根的顶层文件夹」。
 * 同一个导入根下的 `notes/` 和 `clippings/` 算两个星球——
 * 作者说的「一个文件夹一块」指的是肉眼可见的层级。
 */
export function clusterKeyOf(path: string, roots: string[]): string {
  for (const root of roots) {
    if (path.startsWith(root)) {
      const rest = path.slice(root.length).replace(/^\/+/, "");
      const seg = rest.split("/")[0];
      // 文件直接躺在根目录下：归到根本身
      return rest.includes("/") ? `${root}/${seg}` : root;
    }
  }
  return "__other__";
}

/** 集群显示名：路径最后一段 */
export function clusterLabel(key: string): string {
  if (key === "__other__") return "其他";
  const parts = key.split("/").filter(Boolean);
  return parts[parts.length - 1] || key;
}
