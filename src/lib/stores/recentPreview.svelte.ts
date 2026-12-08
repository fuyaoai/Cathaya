// 最近列表卡片的数据源：内容摘要 + 具体修改时间。
//
// 为什么单独一个 store：卡片要显示「每篇文章 2 行内容 + 修改时间」，
// 而 recent 列表本身只有 path/name/openedAt。摘要从文件内容来——
// 不能在渲染里逐行读盘（虚拟滚动每次滚动都会重新渲染可见行），
// 所以在这里做一层 SvelteMap 缓存：
//   - 打开/保存文件时顺手灌入最新摘要（内容就在手上，零额外读盘）
//   - 其余（历史最近项）由 Sidebar 的 effect 对前 30 条做一次预取
//   - LRU 上限 80 条，防长会话内存膨胀
import { SvelteMap } from "svelte/reactivity";
import { invoke } from "@tauri-apps/api/core";

export type FilePreview = {
  /** 纯文本摘要（去 front matter / markdown 语法，~110 字），卡片显示 2 行 */
  snippet: string;
  /** 文件修改时间（unix ms）。0 = 未知（读不到 metadata），时间行留空 */
  mtime: number;
};

const previews = new SvelteMap<string, FilePreview>();
const loading = new Set<string>();
const MAX_ENTRIES = 80;

/** 响应式读取：卡片模板里调用，缓存变了会自动重画 */
export function previewOf(path: string): FilePreview | undefined {
  return previews.get(path);
}

/** 已知文件内容时直接灌入（打开/保存/外部变更跟随），免一次额外读盘 */
export function setPreviewFromContent(
  path: string,
  content: string,
  mtimeMs?: number,
): void {
  previews.set(path, {
    snippet: extractSnippet(content),
    mtime: mtimeMs ?? Date.now(),
  });
  trim();
}

/** 没有现成内容时后台读一次（仅被 effect 对可见范围调用，结果进缓存） */
export function ensurePreview(path: string): void {
  if (previews.has(path) || loading.has(path)) return;
  loading.add(path);
  void (async () => {
    try {
      const r = await invoke<{ path: string; content: string; modified?: number }>(
        "read_file",
        { path },
      );
      previews.set(path, {
        snippet: extractSnippet(r.content),
        mtime: r.modified ?? 0,
      });
      trim();
    } catch {
      // 读不了（权限/刚被删）就没有摘要，卡片退化为「标题 + 时间」
    } finally {
      loading.delete(path);
    }
  })();
}

/**
 * 渲染列表项时调用：有缓存就给缓存，没有就顺手发起一次读取。
 *
 * 为什么要这个而不是在别处批量预取：虚拟列表只渲染**当前可见的**那几项
 * （约 6–8 条），可见才读最省。以前启动时无条件预取前 30 条，
 * 那是 30 次整文件 IPC，只为取 110 个字符的摘要——冷启动白等。
 */
export function previewOrFetch(path: string): FilePreview | undefined {
  const cached = previews.get(path);
  if (!cached) ensurePreview(path);
  return cached;
}

/** 文件被移除（废纸篓/永久删除） */
export function removePreview(path: string): void {
  previews.delete(path);
}

/** 文件被重命名/移动：摘要跟着路径走 */
export function renamePreview(from: string, to: string): void {
  const v = previews.get(from);
  if (v) {
    previews.set(to, v);
    previews.delete(from);
  }
}

function trim(): void {
  if (previews.size <= MAX_ENTRIES) return;
  // SvelteMap 保持插入序，从最旧的开始删
  for (const key of previews.keys()) {
    if (previews.size <= MAX_ENTRIES) break;
    previews.delete(key);
  }
}

/**
 * 抽正文摘要：去 front matter / markdown 语法 / 折叠空白，取前 ~110 字。
 * H1 也去掉——卡片第一行本来就是文件名，摘要再放一遍标题是浪费。
 */
export function extractSnippet(content: string): string {
  let text = content;
  const fm = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  if (fm) text = text.slice(fm[0].length);
  // 开头的 H1 去掉（允许 front matter 剥离后残留的空行）：卡片标题已是文件名
  text = text.replace(/^\s*#\s+.+\r?\n+/, "");
  text = text
    .replace(/```[\s\S]*?```/g, " ") // 代码块整段去掉
    .replace(/`([^`]*)`/g, "$1") // 行内代码留内容
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ") // 图片整个去掉
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // 链接留文字
    .replace(/^\s{0,3}#{1,6}\s+/gm, "") // 标题井号
    .replace(/^\s{0,3}>\s?/gm, "") // 引用符
    .replace(/^\s*[-*+]\s+/gm, "") // 列表符
    .replace(/(\*\*|__|~~)/g, "") // 粗体/删除线标记
    .replace(/\|/g, " "); // 表格分隔线
  return text.replace(/\s+/g, " ").trim().slice(0, 110).trim();
}

/**
 * 卡片时间行的格式（落到具体的修改时间）：
 *   今天15:35 / 昨天12:00 / 10月30日13:24 / 2025年10月30日13:24
 * now 参数只为测试注入。
 */
export function formatMtime(ms: number, now: Date = new Date()): string {
  if (!ms) return "";
  const d = new Date(ms);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (sameDay(d, now)) return `今天${hm}`;
  if (sameDay(d, yesterday)) return `昨天${hm}`;
  if (d.getFullYear() === now.getFullYear()) {
    return `${d.getMonth() + 1}月${d.getDate()}日${hm}`;
  }
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日${hm}`;
}
