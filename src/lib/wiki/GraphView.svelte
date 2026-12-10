<!--
  GraphView.svelte — 双链构成的整个知识图谱。

  三个设计决定：

  1. **只画有链接的文件。** 一个 800 篇的文件夹里，可能 700 篇互相没引用；
     画上去就是一团噪声。孤立节点不显示，图上每个点都是「和别的东西有关系」的。

  2. **自己实现力导向，不引 d3。** 我们要的是「斥力 + 边上的弹簧」这一件事，
     d3-force 带来 30KB 和一套 API 学习成本。这里 60 行写得下，且能按需调参。

  3. **Canvas 而不是 SVG。** 节点上百时 SVG 的 DOM 开销会让拖拽掉帧；
     Canvas 一个 draw call 画完，代价是命中检测要自己算——但这只是
     「找最近的圆点」，比维护上百个 <circle> 便宜。
-->
<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { wiki } from "../wiki/wikiStore.svelte";
  import { openFileInTab } from "../stores/tabs.svelte";
  import { FORCE_LIMIT, spiralLayout } from "./graphLayout";

  let { onClose }: { onClose: () => void } = $props();

  let canvasEl = $state<HTMLCanvasElement | null>(null);
  let wrapEl = $state<HTMLDivElement | null>(null);
  let hoverName = $state<string | null>(null);

  type P = { i: number; x: number; y: number; vx: number; vy: number; deg: number };
  // $state.raw：只关心「整个数组被替换」（初次布局），不关心元素内部属性
  // （每帧都在改 x/y，深度代理会让力导向慢得离谱）。
  let pts = $state.raw<P[]>([]);
  let edges = $state.raw<[number, number][]>([]);
  /** 下标 → 节点信息（path/name），画的时候要读 */
  let meta: { path: string; name: string }[] = [];
  let raf = 0;
  let alpha = 1;

  const RADIUS = 4.5;
  let staticLayout = $state(false);

  /** 已知画布尺寸（px），布局要按它来，否则大图必然溢出 */
  function canvasSize(): { w: number; h: number } {
    const r = wrapEl?.getBoundingClientRect();
    return { w: Math.max(320, r?.width ?? 1100), h: Math.max(240, r?.height ?? 760) };
  }

  function buildLayout() {
    // 只保留有边相连的节点
    const linked = new Set<string>();
    for (const n of wiki.nodes) {
      if (n.out.length > 0) linked.add(n.path);
      for (const t of n.out) linked.add(t);
    }
    const list = wiki.nodes.filter((n) => linked.has(n.path));
    const index = new Map(list.map((n, i) => [n.path, i]));

    meta = list.map((n) => ({ path: n.path, name: n.name }));
    edges = [];
    for (const n of list) {
      const a = index.get(n.path)!;
      for (const t of n.out) {
        const b = index.get(t);
        if (b !== undefined && a !== b) edges.push([a, b]);
      }
    }

    const deg = new Array(list.length).fill(0);
    for (const [a, b] of edges) {
      deg[a]++;
      deg[b]++;
    }

    const { w, h } = canvasSize();
    const n = list.length;

    if (n > FORCE_LIMIT) {
      // 大图：静态螺旋布局（纯函数，见 graphLayout.ts —— 抽出去是为了
      // 能用测试守住「装得进画布」，布局炸开时画面只是空白、不报错）。
      pts = spiralLayout(n, edges, deg, w, h).map((p) => ({ ...p, vx: 0, vy: 0 }));
      staticLayout = true;
      return;
    }

    // 小图：力导向。初始用向日葵螺旋撒点（比随机点收敛快，也不会开局全叠一起）。
    staticLayout = false;
    const R = Math.min(320, 40 + n * 4);
    const GA = Math.PI * (3 - Math.sqrt(5));
    pts = list.map((_, i) => {
      const rad = R * Math.sqrt((i + 0.5) / n);
      const ang = i * GA;
      return {
        i,
        x: Math.cos(ang) * rad * (0.6 + Math.random() * 0.4),
        y: Math.sin(ang) * rad * (0.6 + Math.random() * 0.4),
        vx: 0,
        vy: 0,
        deg: deg[i],
      };
    });
    alpha = 1;
  }

  function step() {
    const n = pts.length;
    if (n === 0) return;

    // 斥力：所有点两两互推。节点数控制在几百以内，O(n²) 可以接受
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = pts[j].x - pts[i].x;
        let dy = pts[j].y - pts[i].y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) {
          dx = (Math.random() - 0.5) * 2;
          dy = (Math.random() - 0.5) * 2;
          d2 = dx * dx + dy * dy + 0.01;
        }
        const d = Math.sqrt(d2);
        // 度数高的节点压得更稳一点
        const rep = (7000 + (pts[i].deg + pts[j].deg) * 300) / d2;
        const fx = (dx / d) * rep;
        const fy = (dy / d) * rep;
        pts[i].vx -= fx;
        pts[i].vy -= fy;
        pts[j].vx += fx;
        pts[j].vy += fy;
      }
    }

    // 边上的弹簧
    for (const [a, b] of edges) {
      const dx = pts[b].x - pts[a].x;
      const dy = pts[b].y - pts[a].y;
      const d = Math.hypot(dx, dy) || 1;
      const target = 150;
      const k = (d - target) * 0.02;
      const fx = (dx / d) * k;
      const fy = (dy / d) * k;
      pts[a].vx += fx;
      pts[a].vy += fy;
      pts[b].vx -= fx;
      pts[b].vy -= fy;
    }

    // 轻微向心，防止飘走
    for (const p of pts) {
      p.vx -= p.x * 0.0025;
      p.vy -= p.y * 0.0025;
      p.vx *= 0.85;
      p.vy *= 0.85;
      p.x += p.vx * alpha;
      p.y += p.vy * alpha;
    }

    alpha = Math.max(0.05, alpha * 0.995);
  }

  function draw() {
    const cv = canvasEl;
    if (!cv) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = cv.width / dpr;
    const h = cv.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const styles = getComputedStyle(cv);
    const fg = styles.getPropertyValue("--cathaya-fg").trim() || "#111";
    const faint = styles.getPropertyValue("--cathaya-faint").trim() || "#999";
    const border = styles.getPropertyValue("--cathaya-border").trim() || "#ddd";
    const accent =
      styles.getPropertyValue("--cathaya-wiki").trim() ||
      styles.getPropertyValue("--cathaya-accent").trim() ||
      "#6b7fd7";

    ctx.clearRect(0, 0, w, h);
    ctx.save();
    // 自适应缩放：力导向的平衡距离是固定的，节点少时会缩成中间一小团、
    // 节点多时会溢出屏幕。按当前包围盒缩放到画布的 78%。
    let scale = 1;
    let cx = 0;
    let cy = 0;
    if (pts.length > 1) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of pts) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      cx = (minX + maxX) / 2;
      cy = (minY + maxY) / 2;
      const bw = Math.max(maxX - minX, 120) + 120; // 留出标签的位置
      const bh = Math.max(maxY - minY, 120) + 120;
      scale = Math.min((w * 0.78) / bw, (h * 0.78) / bh, 2.2);
    }
    ctx.translate(w / 2, h / 2);
    ctx.scale(scale, scale);
    ctx.translate(-cx, -cy);

    // 边
    ctx.strokeStyle = border;
    // 边一多就成了背景雾：5982 条线全用 0.75 透明度会盖住点。
    // 大图按边数自适应压淡，让「点」和「簇」保持可读。
    ctx.lineWidth = staticLayout ? 0.5 : 0.8;
    ctx.globalAlpha = staticLayout
      ? Math.max(0.12, Math.min(0.6, 1800 / Math.max(1, edges.length)))
      : 0.75;
    for (const [a, b] of edges) {
      ctx.beginPath();
      ctx.moveTo(pts[a].x, pts[a].y);
      ctx.lineTo(pts[b].x, pts[b].y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // 点
    const hovered = hoverName;
    for (const p of pts) {
      const isHover = hovered !== null && meta[p.i]?.name === hovered;
      ctx.beginPath();
      const r = RADIUS + Math.min(4, p.deg * 0.7) + (isHover ? 3 : 0);
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = isHover ? accent : fg;
      ctx.globalAlpha = isHover ? 1 : 0.55;
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    // 节点不多时直接把名字写出来——5 个点还让人一个个悬停去猜太别扭。
    // 节点多了就退回「只显示悬停的那个」，否则满屏文字比点还糊。
    if (pts.length <= 40) {
      ctx.font = "12px ui-sans-serif, -apple-system, system-ui";
      ctx.fillStyle = faint;
      ctx.globalAlpha = 0.9;
      for (const p of pts) {
        const name = meta[p.i]?.name ?? "";
        if (!name) continue;
        const w = ctx.measureText(name).width;
        ctx.fillText(name, p.x - w / 2, p.y + RADIUS + 15);
      }
      ctx.globalAlpha = 1;
    }

    // 悬停时在点旁边写名字（全局只写一个，避免满屏文字）
    if (hovered) {
      const p = pts.find((q) => meta[q.i]?.name === hovered);
      if (p && pts.length > 40) {
        ctx.font = "12px ui-sans-serif, -apple-system, system-ui";
        ctx.fillStyle = faint;
        ctx.fillText(hovered, p.x + 10, p.y + 4);
      }
    }

    ctx.restore();
  }

  function loop() {
    // 大图是静态布局：算完就不再动了，没必要每帧重算一遍再重画
    if (staticLayout) {
      draw();
      return;
    }
    step();
    draw();
    raf = requestAnimationFrame(loop);
  }

  function resize() {
    const cv = canvasEl;
    const wrap = wrapEl;
    if (!cv || !wrap) return;
    const dpr = window.devicePixelRatio || 1;
    const r = wrap.getBoundingClientRect();
    cv.width = r.width * dpr;
    cv.height = r.height * dpr;
    cv.style.width = `${r.width}px`;
    cv.style.height = `${r.height}px`;
  }

  /** 屏幕坐标 → 最近的节点（命中检测，半径给宽一点好点中） */
  function hitTest(clientX: number, clientY: number) {
    const cv = canvasEl;
    if (!cv) return null;
    const r = cv.getBoundingClientRect();
    const x = clientX - r.left - r.width / 2;
    const y = clientY - r.top - r.height / 2;
    let best: P | null = null;
    let bestD = 18 * 18;
    for (const p of pts) {
      const d = (p.x - x) ** 2 + (p.y - y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    return best;
  }

  function onMove(e: MouseEvent) {
    const p = hitTest(e.clientX, e.clientY);
    hoverName = p ? (meta[p.i]?.name ?? null) : null;
    if (canvasEl) canvasEl.style.cursor = p ? "pointer" : "default";
  }

  function onClick(e: MouseEvent) {
    const p = hitTest(e.clientX, e.clientY);
    if (!p) return;
    const m = meta[p.i];
    if (m) {
      void openFileInTab(m.path);
      onClose();
    }
  }

  onMount(() => {
    resize();
    buildLayout();
    raf = requestAnimationFrame(loop);
    const ro = new ResizeObserver(() => {
      resize();
      // 画布变了尺寸，静态布局也得重排（它按画布宽高算）
      if (staticLayout) {
        buildLayout();
        draw();
      }
    });
    if (wrapEl) ro.observe(wrapEl);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  });

  onDestroy(() => cancelAnimationFrame(raf));
</script>

<div class="graph-overlay" role="dialog" aria-label="知识图谱" tabindex="-1"
     onkeydown={(e) => e.key === "Escape" && onClose()}>
  <div class="graph-head">
    <span class="graph-title">
      知识图谱
      <span class="graph-stat">{pts.length} 个文件 · {edges.length} 条链接</span>
    </span>
    <button class="graph-close" onclick={onClose} aria-label="关闭">✕</button>
  </div>
  <div class="graph-body" bind:this={wrapEl}>
    {#if pts.length === 0}
      <div class="graph-empty">
        还没有互相引用的文件。<br />
        在文章里写 <code>[[另一个文件名]]</code> 就会连起来。
      </div>
    {:else}
      <canvas bind:this={canvasEl} onmousemove={onMove} onclick={onClick}></canvas>
    {/if}
  </div>
  <div class="graph-foot">点击圆点打开那篇文件 · Esc 关闭</div>
</div>

<style>
  .graph-overlay {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: flex;
    flex-direction: column;
    /* 用不透明底色，不用毛玻璃：底层如果是欢迎页，透上来的 logo 和按钮
       糊成一团脏色块，比纯色难看得多。 */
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

  .graph-close:hover {
    background: var(--cathaya-hover);
  }

  .graph-body {
    flex: 1;
    min-height: 0;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .graph-body canvas {
    display: block;
  }

  .graph-empty {
    text-align: center;
    color: var(--cathaya-faint);
    font-size: var(--cathaya-fs-14);
    line-height: 2;
  }

  .graph-empty code {
    padding: 0.1rem 0.35rem;
    border-radius: 4px;
    background: var(--cathaya-hover);
    font-size: 0.95em;
  }

  .graph-foot {
    padding: 0.7rem;
    text-align: center;
    font-size: var(--cathaya-fs-12);
    color: var(--cathaya-faint);
  }
</style>
