<!--
  GraphView.svelte — 知识图谱。

  布局模型：**文件夹即星球**（2026-12-10 作者定）。
  每个导入的文件夹是一颗星球，同文件夹的文件天然聚在一起；
  双链只是星球之间的连线；最近打开的文件单独成一颗小星球。
  位置一次算完、打开即静止，不跑物理模拟。

  为什么不用力导向（0.4.0 试过，已撤掉）：力导向只认链接。
  作者实际导入的 4691 个文件里只有 1887 个含双链，剩下 2800 个会被斥力吹到
  天边，打开图谱就是「空的」；而且大图要预热好几秒。

  渲染：Canvas 2D 单 path 批量绘制。实测 5000 节点 + 15000 边只要 2.11ms，
  WebGL 在这个量级没有收益。

  交互：滚轮缩放、拖动平移、拖节点、hover 高亮邻居、点击打开、Esc 关闭。
-->

<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { wiki } from "../wiki/wikiStore.svelte";
  import { openFileInTab } from "../stores/tabs.svelte";
  import { sidebar } from "../stores/sidebar.svelte";
  import {
    clusterKeyOf,
    clusterLabel,
    layoutClusters,
    placeInCluster,
    type ClusterBox,
  } from "./clusterLayout";


  let { onClose }: { onClose: () => void } = $props();

  /** 图上的一个点（静态布局，没有速度） */
  interface SimNode {
    id: string;
    x: number;
    y: number;
    deg: number;
  }
  interface SimLink {
    source: string;
    target: string;
  }

  let canvasEl = $state<HTMLCanvasElement | null>(null);
  let wrapEl = $state<HTMLDivElement | null>(null);
  let hoverName = $state<string | null>(null);
  let ready = $state(false);
  let stats = $state({ nodes: 0, links: 0 });

  /** 节点/边。用 $state.raw：每帧都在改 x/y，深度代理会让物理慢到没法看 */
  let nodes = $state.raw<SimNode[]>([]);
  let links = $state.raw<SimLink[]>([]);
  let meta: { path: string; name: string }[] = [];
  /** 邻接表，hover 高亮用 */
  let nbr: Set<number>[] = [];
  let deg: number[] = [];
  /**
   * id → 节点下标。
   * 不建这个的话渲染每条边都要 nodes.indexOf(a)，1284 条边 × 1447 节点
   * = 每帧 185 万次比较，实测把 1447 节点的预热拖到 8.4 秒。
   */
  let idIndex = new Map<string, number>();
  /**
   * 每个节点的分组色（按所在文件夹）。
   *
   * 这是 Obsidian 图谱最重要的视觉特征：不同文件夹的节点颜色不同，
   * 一眼就能看出「这一坨是项目笔记、那一坨是素材」。少了这个，
   * 上千个同色圆点就是一团均匀噪声，再整齐也不好看。
   */
  let colorIdx = new Int8Array(0);
  /** 集群（星球）信息，渲染标签用 */
  let clusters = $state.raw<ClusterBox[]>([]);
  /** 节点 → 集群下标 */
  let clusterOf = new Int32Array(0);
  /** 边的下标对（渲染直接用，不再解析 source/target） */
  let edgeIdx = new Int32Array(0);

  let raf = 0;

  /** 视图变换：世界坐标 → 屏幕。k 是缩放，tx/ty 是平移 */
  let view = { k: 1, tx: 0, ty: 0 };
  /** 布局包围盒中心，让图正好居中 */
  let fitCx = 0;
  let fitCy = 0;
  let W = 0;
  let H = 0;
  let dpr = 1;

  let hover = -1;
  /** 拖动中的节点下标 */
  let dragIdx = -1;
  /** 拖动节点时鼠标在世界坐标里的偏移 */
  let dragOff = { x: 0, y: 0 };
  /** 正在拖动背景（平移）*/
  let panning = false;
  let panStart = { x: 0, y: 0, tx: 0, ty: 0 };

  const TAU = Math.PI * 2;

  function measure() {
    const r = wrapEl?.getBoundingClientRect();
    if (!r) return;
    W = r.width;
    H = r.height;
    dpr = window.devicePixelRatio || 1;
    if (canvasEl) {
      canvasEl.width = Math.round(W * dpr);
      canvasEl.height = Math.round(H * dpr);
      canvasEl.style.width = `${W}px`;
      canvasEl.style.height = `${H}px`;
    }
  }

  function build() {
    // 画**全部**节点，不再只画有链接的。
    //
    // 之前只画「有出链或被引用」的文件，理由是孤立点在图上是噪声。
    // 但作者实际导入的 4691 个文件里只有 1887 个含双链——剩下 2800 个全被过滤掉，
    // 再被斥力吹到天边，打开就是「图谱是空的」。
    //
    // 现在的模型：文件夹即星球。同文件夹的文件天然聚成一颗星球，
    // 双链只是星球之间的连线。没有双链的文件也在星球里待着。
    const list = wiki.nodes;
    if (list.length === 0) {
      meta = [];
      nodes = [];
      links = [];
      edgeIdx = new Int32Array(0);
      nbr = [];
      deg = [];
      colorIdx = new Int8Array(0);
      clusterOf = new Int32Array(0);
      clusters = [];
      stats = { nodes: 0, links: 0 };
      return;
    }

    meta = list.map((n) => ({ path: n.path, name: n.name }));
    const index = new Map(list.map((n, i) => [n.path, i]));

    const raw: { a: number; b: number }[] = [];
    for (const n of list) {
      const a = index.get(n.path)!;
      for (const t of n.out) {
        const b = index.get(t);
        if (b !== undefined && a !== b) raw.push({ a, b });
      }
    }

    deg = new Array(list.length).fill(0);
    for (const e of raw) {
      deg[e.a]++;
      deg[e.b]++;
    }

    // ---- 集群：按「导入根下的顶层文件夹」分 ----
    const roots = sidebar.folders ?? [];
    const bucket = new Map<string, number[]>();
    for (let i = 0; i < list.length; i++) {
      const k = clusterKeyOf(list[i].path, roots);
      const arr = bucket.get(k);
      if (arr) arr.push(i);
      else bucket.set(k, [i]);
    }
    // 最近打开的文件：如果它不在任何已导入文件夹里，归到「最近打开」集群。
    // 作者说的「散落的、没正式导入的，但也能自然聚在一起」。
    const recentOnly: number[] = [];
    const recentPaths = new Set((sidebar.recent ?? []).map((r) => r.path));
    for (let i = 0; i < list.length; i++) {
      const k = clusterKeyOf(list[i].path, roots);
      if (k === "__other__" && recentPaths.has(list[i].path)) recentOnly.push(i);
    }
    if (recentOnly.length > 0) {
      // 从 __other__ 里拆出来单独成簇
      const other = bucket.get("__other__") ?? [];
      bucket.set(
        "__other__",
        other.filter((i) => !recentOnly.includes(i)),
      );
      bucket.set("__recent__", recentOnly);
    }

    const inputs = [...bucket.entries()]
      .filter(([, arr]) => arr.length > 0)
      .map(([key, arr]) => ({
        key,
        label: key === "__recent__" ? "最近打开" : clusterLabel(key),
        size: arr.length,
      }));

    // 星球大小：最大的那颗半径按节点总数定。
    // 目标是整张图铺满画布——不铺满就缩在中间一点点。
    const placed = layoutClusters(inputs, 320);
    clusters = placed.boxes;

    // ---- 节点坐标：集群内向日葵螺旋 ----
    clusterOf = new Int32Array(list.length);
    const posOf = new Map<number, { x: number; y: number }>();
    clusters.forEach((box, ci) => {
      const arr = bucket.get(box.key) ?? [];
      clusterOf[arr[0]] = ci;
      for (const i of arr) clusterOf[i] = ci;
      const p = placeInCluster(box, arr, deg, 0.88);
      for (const [i, xy] of p) posOf.set(i, xy);
    });

    nodes = list.map((_, i) => {
      const xy = posOf.get(i) ?? { x: 0, y: 0 };
      return {
        id: `n${i}`,
        x: xy.x,
        y: xy.y,
        vx: 0,
        vy: 0,
        fx: null,
        fy: null,
        deg: deg[i],
      };
    });
    links = raw.map((e) => ({ source: `n${e.a}`, target: `n${e.b}` }) as SimLink);

    idIndex = new Map(list.map((_, i) => [`n${i}`, i]));
    edgeIdx = new Int32Array(raw.length * 2);
    for (let i = 0; i < raw.length; i++) {
      edgeIdx[2 * i] = raw[i].a;
      edgeIdx[2 * i + 1] = raw[i].b;
    }

    nbr = Array.from({ length: list.length }, () => new Set<number>());
    for (const e of raw) {
      nbr[e.a].add(e.b);
      nbr[e.b].add(e.a);
    }

    // 颜色 = 集群编号
    colorIdx = new Int8Array(list.length);
    for (let i = 0; i < list.length; i++) colorIdx[i] = Math.min(clusterOf[i], 7);

    stats = { nodes: list.length, links: raw.length };
  }

  /**
   * 预热：物理全部丢给 worker。
   *
   * 主线程立刻用初始螺旋位置画第一帧（所以点开图谱马上有东西看），
   * worker 在后台推进物理，每 12 步把新位置传回来重绘一次。
   * 视觉上是「逐渐长成」，但输入全程不卡——这是比 Obsidian
   * 「从中心炸开慢慢舒展」更好的地方：它那几秒主线程是在算的。
   */
  /**
   * 布局是静态的（文件夹即星球，位置一次算完），所以没有物理要跑：
   * 打开图谱就是最终形态，不用等收敛。
   *
   * 之前用力导向 + worker 预热，1447 个节点要等好几秒，而且没有双链的
   * 文件会被斥力吹到天边。现在这两个问题都不存在了。
   */
  function prewarm() {
    finalizeLayout();
  }

  /** 把图装进画布并标记可交互 */
  function finalizeLayout() {
    if (nodes.length === 0) {
      ready = true;
      draw();
      return;
    }
    // 用集群圆盘算包围盒（比节点极值稳，不会被个别飞出界的点带偏）
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const b of clusters) {
      if (b.cx - b.r < minX) minX = b.cx - b.r;
      if (b.cx + b.r > maxX) maxX = b.cx + b.r;
      if (b.cy - b.r < minY) minY = b.cy - b.r;
      if (b.cy + b.r > maxY) maxY = b.cy + b.r;
    }
    if (!Number.isFinite(minX)) {
      for (const n of nodes) {
        if (n.x < minX) minX = n.x;
        if (n.x > maxX) maxX = n.x;
        if (n.y < minY) minY = n.y;
        if (n.y > maxY) maxY = n.y;
      }
    }
    const bw = Math.max(maxX - minX, 1);
    const bh = Math.max(maxY - minY, 1);
    fitCx = (minX + maxX) / 2;
    fitCy = (minY + maxY) / 2;
    // 留 6% 的边，给集群标签和节点余量
    view = { k: Math.min((W * 0.94) / bw, (H * 0.94) / bh), tx: 0, ty: 0 };
    ready = true;
    draw();
  }

  /** 世界 → 屏幕 */
  function sx(wx: number): number {
    return (wx - fitCx) * view.k + W / 2 + view.tx;
  }
  function sy(wy: number): number {
    return (wy - fitCy) * view.k + H / 2 + view.ty;
  }
  /** 屏幕 → 世界 */
  function wx(px: number): number {
    return (px - W / 2 - view.tx) / view.k + fitCx;
  }
  function wy(py: number): number {
    return (py - H / 2 - view.ty) / view.k + fitCy;
  }

  /**
   * 节点半径：按度数大小，缩放影响用 **k^0.35** 次线性衰减。
   *
   * 不能直接乘 k：fit 之后 k 常常只有 0.3（布局世界比画布大得多），
   * 半径会被压到 1px 以下，整张图看着像一堆灰尘（实测就是这样）。
   * 次线性意味着缩小时节点也小一点，但始终保持在屏幕上看得见的量级。
   */
  function radius(d: number): number {
    return (2.8 + Math.sqrt(d) * 1.9) * Math.pow(view.k, 0.35);
  }

  function draw() {
    const cv = canvasEl;
    if (!cv) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;

    const styles = getComputedStyle(cv);
    const fg = styles.getPropertyValue("--cathaya-fg").trim() || "#111";
    const faint = styles.getPropertyValue("--cathaya-muted").trim() || "#6b6b6b";
    const border = styles.getPropertyValue("--cathaya-border").trim() || "#ddd";
    void border;
    const accent =
      styles.getPropertyValue("--cathaya-wiki").trim() ||
      styles.getPropertyValue("--cathaya-accent").trim() ||
      "#6b7fd7";

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    if (nodes.length === 0) return;

    const hoverSet = hover >= 0 ? nbr[hover] : null;
    const dimmed = hoverSet !== null;

    // ---- 边 ----
    // hover 时把无关的边压到几乎看不见，关系一眼可见
    const edgeW = Math.max(0.4, Math.min(2, 0.8 * Math.pow(view.k, 0.5)));
    if (dimmed) {
      ctx.strokeStyle = fg;
      ctx.globalAlpha = 0.05;
      ctx.lineWidth = edgeW;
      ctx.beginPath();
      for (let e = 0; e < edgeIdx.length; e += 2) {
        const ai = edgeIdx[e];
        const bi = edgeIdx[e + 1];
        if (hoverSet!.has(ai) || ai === hover || hoverSet!.has(bi) || bi === hover) continue;
        const a = nodes[ai];
        const b = nodes[bi];
        ctx.moveTo(sx(a.x), sy(a.y));
        ctx.lineTo(sx(b.x), sy(b.y));
      }
      ctx.stroke();
    }
    // 边用前景色压淡，而不是用 border——border 在浅色主题下几乎是白的，
    // 上千条边叠一起也看不见（实测「边完全消失」）
    ctx.strokeStyle = fg;
    ctx.globalAlpha = dimmed ? 0.3 : 0.16;
    ctx.lineWidth = edgeW;
    ctx.beginPath();
    for (let e = 0; e < edgeIdx.length; e += 2) {
      const ai = edgeIdx[e];
      const bi = edgeIdx[e + 1];
      if (dimmed) {
        if (!hoverSet!.has(ai) && ai !== hover && !hoverSet!.has(bi) && bi !== hover) continue;
      }
      const a = nodes[ai];
      const b = nodes[bi];
      ctx.moveTo(sx(a.x), sy(a.y));
      ctx.lineTo(sx(b.x), sy(b.y));
    }
    ctx.stroke();
    ctx.globalAlpha = 1;

    // ---- 节点 ----
    // 单 path 批量画：5000 节点实测 2.11ms，比逐个 arc+fill（2.65ms）快
    if (dimmed) {
      ctx.fillStyle = faint;
      ctx.globalAlpha = 0.25;
      ctx.beginPath();
      for (let i = 0; i < nodes.length; i++) {
        if (i === hover || hoverSet!.has(i)) continue;
        const n = nodes[i];
        const r = radius(n.deg);
        ctx.moveTo(sx(n.x) + r, sy(n.y));
        ctx.arc(sx(n.x), sy(n.y), r, 0, TAU);
      }
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    // 按色分组：每组一条 path 一次 fill。8 组 = 8 次绘制，
    // 比逐个节点 fill 快得多，又比单色多了层次。
    const palette = [
      accent,
      "var-pal-2", "var-pal-3", "var-pal-4",
      "var-pal-5", "var-pal-6", "var-pal-7", "var-pal-8",
    ];
    const pal = [
      accent,
      styles.getPropertyValue("--cathaya-pal-2").trim() || "#c98b4b",
      styles.getPropertyValue("--cathaya-pal-3").trim() || "#5b9e7a",
      styles.getPropertyValue("--cathaya-pal-4").trim() || "#b05f6d",
      styles.getPropertyValue("--cathaya-pal-5").trim() || "#7c73b8",
      styles.getPropertyValue("--cathaya-pal-6").trim() || "#3f8fa8",
      styles.getPropertyValue("--cathaya-pal-7").trim() || "#a8823c",
      styles.getPropertyValue("--cathaya-pal-8").trim() || "#8a8f9a",
    ];
    void palette;
    for (let g = 0; g < pal.length; g++) {
      ctx.fillStyle = pal[g];
      ctx.globalAlpha = dimmed ? 0.3 : 0.92;
      ctx.beginPath();
      let any = false;
      for (let i = 0; i < nodes.length; i++) {
        if (colorIdx[i] !== g) continue;
        if (dimmed && i !== hover && !hoverSet!.has(i)) continue;
        const n = nodes[i];
        const r = radius(n.deg);
        ctx.moveTo(sx(n.x) + r, sy(n.y));
        ctx.arc(sx(n.x), sy(n.y), r, 0, TAU);
        any = true;
      }
      if (any) ctx.fill();
    }
    ctx.globalAlpha = 1;

    // 被 hover 的节点描一圈，明确「就是它」
    if (hover >= 0) {
      const n = nodes[hover];
      ctx.strokeStyle = fg;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(sx(n.x), sy(n.y), radius(n.deg) + 2, 0, TAU);
      ctx.stroke();
    }

    // ---- 集群标签 ----
    // 每颗星球标上文件夹名，这是「文件夹即星球」最关键的一眼信息
    ctx.font = `600 13px ui-sans-serif, system-ui, -apple-system, "PingFang SC", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const b of clusters) {
      const px = sx(b.cx);
      const py = sy(b.cy - b.r) - 10;
      if (px < -80 || px > W + 80 || py < -20 || py > H + 20) continue;
      ctx.fillStyle = fg;
      ctx.globalAlpha = 0.55;
      ctx.fillText(`${b.label} · ${b.size}`, px, py);
    }
    ctx.globalAlpha = 1;

    // ---- 节点标签 ----
    // 缩放够大才铺开标；否则只标 hover 的那一小圈，避免糊成一团
    const showAll = view.k > 1.1;
    ctx.font = `11px ui-sans-serif, system-ui, -apple-system, "PingFang SC", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (let i = 0; i < nodes.length; i++) {
      const isHover = i === hover;
      const isNbr = hoverSet?.has(i) ?? false;
      if (!showAll && !isHover && !isNbr) continue;
      const n = nodes[i];
      const px = sx(n.x);
      const py = sy(n.y) + radius(n.deg) + 3;
      if (px < -50 || px > W + 50 || py < -20 || py > H + 20) continue;
      const name = meta[i]?.name ?? "";
      if (!name) continue;
      ctx.fillStyle = isHover ? fg : faint;
      ctx.globalAlpha = isHover || isNbr ? 1 : 0.75;
      const text = name.length > 16 ? name.slice(0, 15) + "…" : name;
      ctx.fillText(text, px, py);
    }
    ctx.globalAlpha = 1;
  }

  /** 屏幕坐标 → 命中的节点下标（从后往前，后面的在上层） */
  function hitTest(px: number, py: number): number {
    const wx0 = wx(px);
    const wy0 = wy(py);
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      // 命中半径给宽一点（屏幕 14px），小圆点也点得中
      const rWorld = Math.max(radius(n.deg), 14 / view.k);
      const d = (n.x - wx0) ** 2 + (n.y - wy0) ** 2;
      if (d < rWorld * rWorld && d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  function localXY(e: MouseEvent): { x: number; y: number } {
    const r = canvasEl!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function onMove(e: MouseEvent) {
    const { x, y } = localXY(e);
    if (dragIdx >= 0) {
      // 静态布局：直接改坐标
      const n = nodes[dragIdx];
      n.x = wx(x) - dragOff.x;
      n.y = wy(y) - dragOff.y;
      draw();
      return;
    }
    if (panning) {
      view.tx = panStart.tx + (x - panStart.x);
      view.ty = panStart.ty + (y - panStart.y);
      draw();
      return;
    }
    const i = hitTest(x, y);
    if (i !== hover) {
      hover = i;
      hoverName = i >= 0 ? meta[i]?.name ?? null : null;
      draw();
    }
    if (canvasEl) canvasEl.style.cursor = i >= 0 ? "pointer" : panning ? "grabbing" : "grab";
  }

  function onDown(e: MouseEvent) {
    const { x, y } = localXY(e);
    const i = hitTest(x, y);
    if (i >= 0) {
      dragIdx = i;
      const n = nodes[i];
      dragOff = { x: wx(x) - n.x, y: wy(y) - n.y };
      panStart = { x, y, tx: view.tx, ty: view.ty };
      if (canvasEl) canvasEl.style.cursor = "grabbing";
    } else {
      panning = true;
      panStart = { x, y, tx: view.tx, ty: view.ty };
      if (canvasEl) canvasEl.style.cursor = "grabbing";
    }
  }

  function onUp(e: MouseEvent) {
    if (dragIdx >= 0) {
      const { x, y } = localXY(e);
      const moved = Math.hypot(x - (panStart.x || x), y - (panStart.y || y));
      // 鼠标没怎么动 = 点击，不是拖动 → 打开文件
      if (moved < 4 && meta[dragIdx]) {
        void openFileInTab(meta[dragIdx].path);
        onClose();
        return;
      }
      dragIdx = -1;
    }
    panning = false;
    if (canvasEl) canvasEl.style.cursor = "grab";
  }

  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const { x, y } = localXY(e);
    const before = { x: wx(x), y: wy(y) };
    // 指数缩放，手感均匀
    const factor = Math.exp(-e.deltaY * 0.0015);
    const k = Math.max(0.05, Math.min(8, view.k * factor));
    view.k = k;
    // 以鼠标为中心缩放：缩放前后鼠标下的世界坐标不变
    const after = { x: wx(x), y: wy(y) };
    view.tx += (after.x - before.x) * k;
    view.ty += (after.y - before.y) * k;
    draw();
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") onClose();
  }

  onMount(() => {
    measure();
    build();
    draw();
    prewarm();
    const ro = new ResizeObserver(() => {
      measure();
      draw();
    });
    if (wrapEl) ro.observe(wrapEl);
    const onResize = () => {
      measure();
      draw();
    };
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("resize", onResize);
    };
  });

  onDestroy(() => {
    cancelAnimationFrame(raf);
  });
</script>

<div
  class="graph-overlay"
  role="dialog"
  aria-label="知识图谱"
  tabindex="-1"
  onkeydown={onKeydown}
>
  <div class="graph-head">
    <span class="graph-title">
      知识图谱
      <span class="graph-stat">{stats.nodes} 个文件 · {stats.links} 条链接</span>
    </span>
    <button class="graph-close" onclick={onClose} aria-label="关闭">✕</button>
  </div>
  <div class="graph-body" bind:this={wrapEl}>
    {#if stats.nodes === 0}
      <div class="graph-empty">
        还没有互相引用的文件。<br />
        在文章里写 <code>[[另一个文件名]]</code> 就会连起来。
      </div>
    {:else}
      <canvas
        bind:this={canvasEl}
        onmousemove={onMove}
        onmousedown={onDown}
        onmouseup={onUp}
        onmouseleave={onUp}
        onwheel={onWheel}
      ></canvas>
      {#if !ready}
        <div class="graph-loading">正在布局…</div>
      {/if}
      {#if hoverName}
        <div class="graph-hover">{hoverName}</div>
      {/if}
    {/if}
  </div>
  <div class="graph-foot">
    滚轮缩放 · 拖动平移 · 拖节点调整 · 点击打开 · Esc 关闭
  </div>
</div>

<style>
  .graph-overlay {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: flex;
    flex-direction: column;
    /* 不透明底色：底层是欢迎页时，毛玻璃会把 logo 和按钮糊成脏色块 */
    background: var(--cathaya-bg);
    outline: none;
  }

  .graph-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.9rem 1.1rem;
    /* 顶栏红绿灯那一条的右边，避开窗口控制按钮 */
    padding-left: 5.5rem;
  }

  .graph-title {
    font-size: var(--cathaya-fs-13);
    font-weight: 600;
    color: var(--cathaya-fg);
  }

  .graph-stat {
    margin-left: 0.6rem;
    font-weight: 400;
    color: var(--cathaya-faint);
  }

  .graph-close {
    width: 28px;
    height: 28px;
    border-radius: 50%;
    border: 1px solid var(--cathaya-border);
    background: var(--cathaya-bg);
    color: var(--cathaya-fg);
    cursor: pointer;
    font-size: 12px;
    line-height: 1;
  }

  .graph-body {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  .graph-body canvas {
    display: block;
    cursor: grab;
  }

  .graph-empty {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-direction: column;
    gap: 0.4rem;
    color: var(--cathaya-faint);
    font-size: var(--cathaya-fs-13);
    line-height: 2;
    text-align: center;
  }

  .graph-empty code {
    padding: 0.1em 0.4em;
    border-radius: 4px;
    background: var(--cathaya-code-bg, rgba(0, 0, 0, 0.05));
    font-size: 0.92em;
  }

  .graph-loading {
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    color: var(--cathaya-faint);
    font-size: var(--cathaya-fs-13);
    pointer-events: none;
  }

  .graph-hover {
    position: absolute;
    left: 1.1rem;
    bottom: 0.9rem;
    padding: 0.25rem 0.6rem;
    border-radius: 6px;
    background: var(--cathaya-card-bg, rgba(0, 0, 0, 0.04));
    color: var(--cathaya-fg);
    font-size: var(--cathaya-fs-12, 12px);
    pointer-events: none;
  }

  .graph-foot {
    padding: 0.7rem 1.1rem;
    color: var(--cathaya-faint);
    font-size: var(--cathaya-fs-12, 12px);
    text-align: center;
  }
</style>
