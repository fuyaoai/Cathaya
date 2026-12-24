// Cathaya 设置
//
// 持久化到 app data 目录的 settings.json（走 Rust 的 load_state/save_state，原子写）。
//
// 为什么这些开关存在，而不是直接把功能删掉或写死：
//   作者对「顶栏显示品牌+文件名」和「多标签页」两件事都还没想清楚要不要，
//   所以先做成开关自己体验一段时间，**想清楚了再决定删哪边**。
//   也就是说这里的每一项都可能在未来变成「写死的默认行为」然后开关被删掉，
//   这是有意的临时状态，不是设计洁癖。
//
// 加载策略和 ui.json 一样：逐字段 `??` 兜默认值。
// 这样以后加新开关，老的 settings.json 不会因为缺字段而整体读失败。

import { invoke } from "@tauri-apps/api/core";

export type ThemeMode = "light" | "dark" | "system";

/**
 * 全局字号档位（作者 2026-12-08 定：三档，默认中号，中号正文 16px）。
 *
 * 影响的是**整个界面**，不只是正文：小 14 / 中 16 / 大 18 的正文，
 * 界面字号同步 12 / 13 / 14。落地方式见 applyFontScale()。
 */
export type FontScale = "small" | "medium" | "large";

/** 编辑器正文字体：系统黑体 / 衬线（长文阅读友好） */
export type EditorFont = "system" | "serif";

export type Settings = {
  /** 顶栏左边的 🌲 标志 */
  showBrand: boolean;
  /** 顶栏中间的「当前文件名 + 所在目录」 */
  showFilePath: boolean;
  /** 多标签页。关掉 = 一次只显示一个文件 */
  useTabs: boolean;
  /** 跟随符号链接（PRD §3.1.3-A ⑤）。关掉 = 链接目录不展开 */
  followSymlinks: boolean;
  /**
   * 允许 HTML 文件里的脚本运行（动态网页/可点击交互）。
   * 默认开——用户看的是自己本地的 HTML；关掉回到"完全静态 + 禁脚本"的安全模式。
   * 注意：打开不受信任的 HTML 时建议关闭。
   */
  allowHtmlScripts: boolean;
  /**
   * 外观：亮色 / 暗色 / 跟随系统。侧边栏底栏那个三格开关改的就是这个。
   * 落地方式见 applyTheme()。
   */
  themeMode: ThemeMode;
  /**
   * 「新建」文件默认存到哪个文件夹。
   * null = 还没设过；此时第一次点新建会让用户选一次文件夹，然后记成默认值
   * （而不是每次新建都弹一个保存对话框——那是这个设置想消掉的摩擦）。
   */
  defaultSaveDir: string | null;
  /** 编辑器正文字体。默认系统黑体（和界面一致） */
  editorFont: EditorFont;
  /**
   * 全局字号档位。取代了原来的 editorFontSize（单值）。
   * 旧配置里若只有 editorFontSize，按 migrateFontScale() 映射过来。
   */
  fontScale: FontScale;
  /** 编辑器正文行宽（px，正文栏的最大宽度）。默认 800，即改造前的固定值 */
  editorLineWidth: number;
};

const DEFAULTS: Settings = {
  showBrand: true,
  showFilePath: true,
  useTabs: true,
  followSymlinks: true,
  allowHtmlScripts: true,
  themeMode: "system",
  defaultSaveDir: null,
  editorFont: "system",
  fontScale: "medium",
  editorLineWidth: 720,
};

/** 每一档对应的正文字号（px）。中号 16 是作者定的 */
export const FONT_SCALE_BODY: Record<FontScale, number> = {
  small: 14,
  medium: 16,
  large: 18,
};

/** 字号三档的顺序（⌘+ / ⌘- 步进用） */
export const FONT_SCALE_ORDER: FontScale[] = ["small", "medium", "large"];

/** 按方向步进字号档位：到端点就停住，不环绕（⌘+ / ⌘- 连按不会跳回最小） */
export function stepFontScale(current: FontScale, delta: 1 | -1): FontScale {
  const i = FONT_SCALE_ORDER.indexOf(current);
  // 非法值（老配置/手改 settings.json）统一落回中号，别因为 -1 索引飘到 small
  if (i < 0) return "medium";
  const next = Math.min(FONT_SCALE_ORDER.length - 1, Math.max(0, i + delta));
  return FONT_SCALE_ORDER[next];
}

/** 每一档对应的正文行高。中文舒适区 1.8–1.9 */
export const FONT_SCALE_LINE_HEIGHT: Record<FontScale, number> = {
  small: 1.8,
  medium: 1.85,
  large: 1.9,
};

/**
 * 把老的 editorFontSize（单值）映射到新档位。
 *
 * 关键一条：旧默认值 15 要映射成 medium，不能映射成 small——
 * 否则所有没动过设置的老用户一升级字号就变小了。
 */
function migrateFontScale(s: Partial<Settings> & { editorFontSize?: number }): FontScale {
  if (s.fontScale === "small" || s.fontScale === "medium" || s.fontScale === "large") {
    return s.fontScale;
  }
  const old = s.editorFontSize;
  if (old == null || old === 15) return "medium";
  if (old <= 15) return "small";
  if (old >= 17) return "large";
  return "medium";
}

export const settings = $state<Settings>({ ...DEFAULTS });

// ===== 主题落地 =====
//
// CSS 只认 <html data-theme="light"> / "dark" 两个确定值，
// 「跟随系统」在这里用 matchMedia 解析掉（理由见 global.css 注释）。

// typeof 双重判断不是防御洁癖：测试环境（jsdom/node）里有 window 但**没有**
// matchMedia，只判断 window 存在会让所有 import 到 settings 的测试文件直接崩。
const darkQuery =
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)")
    : null;

export function applyTheme(): void {
  if (typeof document === "undefined") return;
  const mode = settings.themeMode;
  const dark = mode === "dark" || (mode === "system" && !!darkQuery?.matches);
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  try {
    localStorage.setItem("cathaya.themeMode", mode);
  } catch {
    // localStorage 只是首帧防闪的镜像，写不进去不影响功能
  }
}

// 系统主题变了要跟着变——但只在 themeMode === "system" 时有意义，
// applyTheme 内部已经判断了，这里无脑重算即可。
darkQuery?.addEventListener("change", () => applyTheme());

/**
 * 字号档位落地：往 <html> 写 data-font，CSS 里三档各给一套字阶 token。
 *
 * 为什么用属性而不是直接算 px 塞进 style：
 *   CSS 变量在全局作用域里改一次，所有组件同时生效，不用逐个组件传值；
 *   而且首帧之前 index.html 的内联脚本就能先写上，不会闪一下。
 */
export function applyFontScale(): void {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-font", settings.fontScale);
  try {
    localStorage.setItem("cathaya.fontScale", settings.fontScale);
  } catch {
    // 镜像而已，写不进去不影响功能
  }
}

export async function initSettings(): Promise<void> {
  try {
    const s = await invoke<Partial<Settings> | null>("load_state", { key: "settings" });
    if (s) {
      settings.showBrand = s.showBrand ?? DEFAULTS.showBrand;
      settings.showFilePath = s.showFilePath ?? DEFAULTS.showFilePath;
      settings.useTabs = s.useTabs ?? DEFAULTS.useTabs;
      settings.followSymlinks = s.followSymlinks ?? DEFAULTS.followSymlinks;
      settings.allowHtmlScripts = s.allowHtmlScripts ?? DEFAULTS.allowHtmlScripts;
      settings.themeMode = s.themeMode ?? DEFAULTS.themeMode;
      settings.defaultSaveDir = s.defaultSaveDir ?? DEFAULTS.defaultSaveDir;
      settings.editorFont = s.editorFont ?? DEFAULTS.editorFont;
      settings.fontScale = migrateFontScale(s as Partial<Settings> & { editorFontSize?: number });
      settings.editorLineWidth = s.editorLineWidth ?? DEFAULTS.editorLineWidth;
    }
  } catch (e) {
    // 读不出来就用默认值，不该因为设置文件坏了就打不开 app
    console.warn("读取设置失败，使用默认值：", e);
  }
  // settings.json 是权威值，覆盖 index.html 里那个 localStorage 镜像的猜测
  applyTheme();
  applyFontScale();
}

async function persist(): Promise<void> {
  try {
    await invoke("save_state", { key: "settings", value: { ...settings } });
  } catch (e) {
    console.warn("保存设置失败：", e);
  }
}

/**
 * 改一项设置并落盘。
 *
 * 这里不做防抖：设置是人手点的，一次点击写一个文件完全不成问题。
 * （对比 splitRatio 的拖拽，那个一秒能触发几十次，所以那边才分了
 *   setSplitRatio / commitSplitRatio 两个函数。）
 */
export function setSetting<K extends keyof Settings>(key: K, value: Settings[K]): void {
  if (settings[key] === value) return;
  settings[key] = value;
  if (key === "themeMode") applyTheme();
  if (key === "fontScale") applyFontScale();
  void persist();
}

/** 只有布尔开关能 toggle（themeMode / defaultSaveDir 得用 setSetting） */
type BooleanKeys = {
  [K in keyof Settings]: Settings[K] extends boolean ? K : never;
}[keyof Settings];

export function toggleSetting(key: BooleanKeys): void {
  setSetting(key, !settings[key]);
}

/** 恢复默认值（设置面板底部那个按钮） */
export function resetSettings(): void {
  Object.assign(settings, DEFAULTS);
  applyTheme();
  applyFontScale();
  void persist();
}
