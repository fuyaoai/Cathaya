// Cathaya 编辑器状态（全局 Svelte store）
// P3: 接入 tabs 系统——currentFile / openFile 全部按"当前激活标签"工作

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { untrack } from "svelte";
import { addToRecent, createNewFile, listDir, touchRecentModified } from "./sidebar.svelte";
import { setPreviewFromContent } from "./recentPreview.svelte";
import {
  getActiveTab,
  tabs,
  setTabDirty,
  setTabPath,
  registerSaveFlusher,
} from "./tabs.svelte";

// 当前打开的文件（从 activeTab 派生）
export const currentFile = $state<{
  path: string | null;
  content: string; // 磁盘上的原始内容
  /**
   * 最近一次序列化的用户内容（null = 内容和磁盘一致）。
   *
   * 注意：这个字段**不一定是最新**——编辑器为了性能把序列化从"每键"
   * 改成了防抖（300ms）。保存/比对之前必须通过 serializeFlusher 强制
   * 序列化一次（见 saveFile），"现在有没有未保存改动"请用 dirtyState。
   */
  dirty: string | null;
  /**
   * 实时脏标志（O(1)）：编辑器有未保存改动就为 true，包括还在防抖
   * 窗口里、尚未序列化成字符串的那几键。外部修改检测靠它判断"本地
   * 有没有改动"，不能拿 dirty（可能过期）判断。
   */
  dirtyState: boolean;
  revision: number; // 每次「内容来自磁盘」就 +1，编辑器靠它判断要不要重灌
  /**
   * 草稿的目标目录（path 为 null 时才有意义）。
   * 用户真的敲了字，saveFile 会按它把文件创建出来。
   */
  pendingDir: string | null;
  /**
   * 草稿标题（用户在第一行敲的内容）。
   * 落盘时优先拿它当文件名；空的话才用当天日期。
   * 放在这里而不是 TiptapEditor 本地，是因为落盘逻辑在 store 里。
   */
  draftTitle: string;
}>({
  path: null,
  content: "",
  dirty: null,
  dirtyState: false,
  revision: 0,
  pendingDir: null,
  draftTitle: "",
});

/**
 * 当前标签指向的文件已经不在磁盘上了。
 *
 * 以前这种情况会继续往下读：read_file 报错、PDF 走 asset:// 白屏，
 * 或者更糟——读到一段二进制当文本渲染成乱码，再配一个红色 toast。
 * 现在直接停下，内容区只显示一行灰字（学 WPS 的做法），
 * 用户切走时把这个文件从「最近」里清掉。
 */
export const missingFile = $state<{ path: string | null }>({ path: null });

// 保存状态
export const saveStatus = $state<{
  state: "idle" | "saving" | "saved" | "error";
  message: string;
}>({
  state: "idle",
  message: "",
});

// 外部修改通知（顶部浮条）
export const externalChangeNotice = $state<{
  visible: boolean;
  path: string;
  kind: string;
}>({
  visible: false,
  path: "",
  kind: "",
});

// 当前字符数
export const charCount = $state({ words: 0, chars: 0 });

let unlistenFileChanged: UnlistenFn | null = null;
let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
const AUTOSAVE_DELAY = 1500; // 1.5s

/**
 * 大文档阈值（PRD §8.1）：超过这个字符数进入「大文档模式」——
 * 编辑器重建为精简扩展（关语法高亮 + Typography），只保留基础渲染。
 * 量级：5 万汉字 ≈ 150KB UTF-8。
 */
export const LARGE_DOC_THRESHOLD = 50000;

/**
 * 编辑器注册的"强制序列化"钩子：返回编辑器当前内容（markdown 字符串）。
 *
 * 为什么需要它：序列化从每键改成了防抖，currentFile.dirty 在用户连续
 * 打字时是过期的。保存（⌘S / 自动保存 / 关窗落盘）必须拿到**最新**内容，
 * 所以 saveFile 前先调这个钩子让编辑器立即序列化一次。
 * 注册方向：TiptapEditor → cathaya，和 tabs 的 registerSaveFlusher 同理。
 */
let serializeFlusher: (() => string | null) | null = null;
export function registerSerializeFlusher(fn: () => string | null): void {
  serializeFlusher = fn;
}

/**
 * 注销序列化钩子——只在它还是自己注册的那一个时清。
 *
 * 为什么需要：TiptapEditor 和 SourceEditor 会随视图切换卸载/挂载。
 * 光注册不注销的话，切到源码模式后 flusher 还指着已销毁的 Tiptap 实例，
 * 保存时会去序列化一个死编辑器。传 fn 进来比对，避免「新的先挂载、旧的
 * 才销毁」时把别人刚注册的钩子一起清掉。
 */
export function clearSerializeFlusher(fn: () => string | null): void {
  if (serializeFlusher === fn) serializeFlusher = null;
}

/**
 * 「第几次切文件」的序号。每次 $effect 跑就 +1。
 *
 * 为什么需要它：loadFile 是异步的，而 $effect 里**不能 await**（await 之后
 * 读到的依赖不会被追踪，而且 effect 本来就是同步返回的）。所以快速切标签时
 * 会有多个 loadFile 同时在飞，谁先谁后完全看 read_file 的耗时。
 *
 * 没有这个序号会出三件事（都有回归测试盯着，见 fileSync.test.svelte.ts）：
 *   1. 慢的那次后返回，把 currentFile 覆盖成**已经切走**的文件内容；
 *   2. watch_file 最后一次调用是旧文件，于是当前文件的外部改动收不到通知；
 *   3. 监听器泄漏——见 loadFile 里的注释。
 *
 * loadFile 每过一个 await 就对一次序号，不是自己那一代就立刻收手。
 */
let loadGeneration = 0;

// ===== 内部：currentFile 跟 activeTab 同步 =====

// 当 activeTab 变化时，加载对应文件
// 注意：$effect 只能在组件初始化期间创建，所以包成函数由 App.svelte 调用
export function initFileSync(): void {
  $effect(() => {
    const tab = getActiveTab();
    const gen = ++loadGeneration;

    invoke("unwatch_file").catch(() => {});

    if (!tab) {
      // 没有标签
      missingFile.path = null;
      currentFile.path = null;
      currentFile.pendingDir = null;
      currentFile.draftTitle = "";
      currentFile.content = "";
      currentFile.dirty = null;
      currentFile.dirtyState = false;
      charCount.chars = 0;
      charCount.words = 0;
      externalChangeNotice.visible = false;
      return;
    }

    if (tab.path) {
      // 有路径：读 + 监听
      void loadFile(tab.path, gen);
    } else {
      // 草稿标签：还没落盘，但记着该存进哪个目录
      missingFile.path = null;
      currentFile.path = null;
      currentFile.pendingDir = tab.pendingDir ?? null;
      currentFile.draftTitle = "";
      currentFile.content = "";
      currentFile.dirty = null;
      currentFile.dirtyState = false;
      charCount.chars = 0;
      charCount.words = 0;
    }
  });
}

/**
 * 确保「磁盘上的文件变了」这个监听器**只注册一次**。
 *
 * 原来是每次 loadFile 都 listen 一遍、切文件时先 unlisten 上一个。
 * 那个写法在快速切标签时必漏：第二次 effect 跑的时候，第一次的 loadFile
 * 还停在 await 上、还没给 unlistenFileChanged 赋值，所以「取消旧监听」
 * 那段看到的是 null，什么也没取消；两次 listen 都成功之后又都往同一个
 * 变量上写，先到的那个就永远没人能取消了。
 *
 * 根本上这个监听器**不需要**跟着文件走：后端一次只 watch 一个文件，
 * 而 handleFileChanged 自己会拿 payload.path 跟 currentFile.path 比。
 * 注册一次、活到进程结束，整类竞态直接消失。
 */
async function ensureFileChangedListener(): Promise<void> {
  if (unlistenFileChanged) return;
  // 占位，防止两个并发的 loadFile 都以为自己该注册
  unlistenFileChanged = () => {};
  unlistenFileChanged = await listen<{ path: string; kind: string }>(
    "file-changed",
    (event) => {
      void handleFileChanged(event.payload);
    },
  );
}

/** 是不是二进制查看类文件（PDF）——不读内容，交给 PdfViewer 用 asset:// 渲染 */
function isBinaryViewerPath(path: string): boolean {
  return /\.pdf$/i.test(path);
}

async function loadFile(path: string, gen: number): Promise<void> {
  // 先确认文件还在。不在就什么都不读——不读就不会有乱码/白屏，
  // 内容区由 App 渲染一行灰字。
  const alive = await invoke<boolean>("file_exists", { path }).catch(() => true);
  if (gen !== loadGeneration) return;
  if (!alive) {
    missingFile.path = path;
    currentFile.path = path;
    currentFile.content = "";
    currentFile.dirty = null;
    currentFile.dirtyState = false;
    charCount.chars = 0;
    charCount.words = 0;
    return;
  }
  missingFile.path = null;
  // 注意：这个函数的前半段是在 initFileSync 的 $effect 里同步执行的，
  // 所以这里【绝不读、绝不写任何响应式状态】（尤其 sidebar.recent）——
  // 否则该状态会被注册成 effect 依赖，之后每次文件操作都会重跑这个 effect，
  // 造成「打开 → 重新加载 → 再打开」的无限循环（fileSync 测试抓过现行）。
  // 「修改浮顶」的重排因此放在切换入口（openFileInTab/activateTab）里做。

  // PDF 等二进制：不 read_file（内容读不了也读不得），只登记 path + 监听，
  // 渲染交给 PdfViewer（asset:// 协议由 webview 自己解析）。
  if (isBinaryViewerPath(path)) {
    if (gen !== loadGeneration) return;
    // ⚠️ 这段写入全部发生在本 effect 的同步跟踪段内：
    // addToRecent 会**先读后写** sidebar.recent，不包 untrack 的话 recent
    // 就成了本 effect 的依赖，而写入的 openedAt = Date.now() 每次都是新值，
    // effect 立即自我重跑 → 再读再写 → 无限同步循环，直到 Svelte 拖出
    // effect_update_depth_exceeded（2026-11-02 用户实测：点 PDF 必现）。
    // Markdown 分支没这个问题：它的状态写入都在 await 之后（跟踪段外）。
    untrack(() => {
      currentFile.path = path;
      currentFile.content = "";
      currentFile.dirty = null;
      currentFile.dirtyState = false;
      currentFile.revision++;
      saveStatus.state = "idle";
      saveStatus.message = "";
      updateCharCount("");
      addToRecent(path);
      setPreviewFromContent(path, "", Date.now());
    });
    await ensureFileChangedListener();
    if (gen !== loadGeneration) return;
    // PDF / HTML 是只读的：改了也没法合并回来，监听没有意义。
    // 之前这里照样 watch_file，遇到 iCloud 占位文件、权限受限的目录、
    // 或者路径上带符号链接时 notify 会返回 "No path was found"，
    // 而这个 await 没有 catch → 变成未捕获的 Promise 错误弹给用户
    // （2026-12-09 作者打开桌面上的 PDF 实测到）。
    await invoke("unwatch_file").catch(() => {});
    return;
  }

  try {
    const result = await invoke<{
      path: string;
      content: string;
      modified?: number;
    }>("read_file", { path });
    // 已经切到别的文件了 → 这份内容是过期的，一个字都不能往 currentFile 里写
    if (gen !== loadGeneration) return;

    currentFile.path = result.path;
    currentFile.content = result.content;
    currentFile.dirty = null;
    currentFile.dirtyState = false;
    currentFile.revision++;
    saveStatus.state = "idle";
    saveStatus.message = "";
    updateCharCount(result.content);

    addToRecent(result.path, result.modified);
    setPreviewFromContent(result.path, result.content, result.modified);

    await ensureFileChangedListener();
    if (gen !== loadGeneration) return;

    // 监听失败只意味着"收不到外部修改提示"，不该让打开文件这件事失败。
    // 典型失败场景：iCloud 占位文件、权限受限目录、路径含符号链接。
    await invoke("watch_file", { path }).catch(() => {});
  } catch (err) {
    // 出错提示也要认代：切走之后再冒出「打开失败」是在说别人的事
    if (gen !== loadGeneration) return;
    saveStatus.state = "error";
    saveStatus.message = `打开失败: ${err}`;
  }
}

/**
 * 收到「磁盘上的文件变了」时，先判断这到底是不是**别人**改的。
 *
 * 为什么需要判断：我们自己的保存也会触发这个事件。
 * write_md_file 是原子写（写 .md.tmp 再 rename 成 .md），Rust 那边只过滤掉了
 * .tmp，rename 的**目标**就是 .md 本身，照样会被监听器捕获。
 *
 * 于是出现过这个 bug：连续打字时，自动保存落盘 → 你又敲了一个字（dirty 重新
 * 非空）→ FSEvents 的通知这才姗姗来迟（有上百毫秒延迟还会合并）→ 被当成
 * 外部修改，弹出「磁盘上的文件已被外部修改」。明明是自己写的。
 *
 * 判据用**比内容**而不是「保存后 N 毫秒内忽略」：
 *   FSEvents 的延迟不确定，时间窗开小了漏报，开大了会把真的外部修改一起吞掉。
 *   比内容是确定的——磁盘上的东西和我们以为落盘的东西一样，就是自己写的。
 */
async function handleFileChanged(payload: { path: string; kind: string }): Promise<void> {
  if (payload.path !== currentFile.path) return;

  // 正在保存：磁盘已经是新内容了，但 currentFile.content 还没来得及更新。
  // 这一小段窗口里比内容会误判，直接跳过——保存完不需要重载，我们本来就知道内容。
  if (saveStatus.state === "saving") return;

  let disk: string;
  try {
    const result = await invoke<{ path: string; content: string }>("read_file", {
      path: payload.path,
    });
    // 读的过程中用户可能已经切走了文件
    if (payload.path !== currentFile.path) return;
    disk = result.content;
  } catch {
    // 读不出来（比如刚被删）就交给原来的逻辑提示一下，别静悄悄咽掉
    externalChangeNotice.visible = true;
    externalChangeNotice.path = payload.path;
    externalChangeNotice.kind = payload.kind;
    return;
  }

  // 磁盘内容 == 我们以为落盘的内容 → 这就是我们自己写的，什么都不用做
  if (disk === currentFile.content) return;

  if (!currentFile.dirtyState) {
    // 本地没改动，直接跟上磁盘（内容已经读到了，不用再读一遍）
    currentFile.content = disk;
    currentFile.revision++;
    updateCharCount(disk);
    setPreviewFromContent(payload.path, disk, Date.now());
  } else {
    // 本地有改动 + 磁盘也变了 = 真冲突，这才该问用户
    externalChangeNotice.visible = true;
    externalChangeNotice.path = payload.path;
    externalChangeNotice.kind = payload.kind;
  }
}

// ===== 公共 API =====

/**
 * 把后端返回的保存错误翻译成用户看得懂的话。
 *
 * 重点识别 macOS TCC 权限拒绝（"Operation not permitted"）：Cathaya 访问
 * 桌面/文稿/下载这些受保护目录，如果没授权会静默 EPERM——直接甩一行
 * "保存失败: ... not permitted" 用户不知道去哪修。给出明确的指引。
 */
function friendlySaveError(err: unknown): string {
  const s = String(err);
  if (/not permitted|permission denied|eperm|eacces/i.test(s)) {
    return (
      "保存失败：没有写入权限（macOS 隐私保护）。" +
      "请到「系统设置 → 隐私与安全性 → 完全磁盘访问」勾选你的终端，" +
      "或把文件移到其他文件夹后重试"
    );
  }
  return `保存失败: ${s}`;
}

/** 文件名里不能出现 / : 之类；换行、连续空白也压掉 */
function sanitizeFileName(raw: string): string {
  const cleaned = raw
    .replace(/[/:\\]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || todayName();
}

/** 今天日期，用作草稿的默认文件名（2026-12-09） */
function todayName(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** 在 dir 里找一个没被占用的「base.md」/「base 2.md」… */
async function freeName(dir: string, base: string): Promise<string> {
  let taken = new Set<string>();
  try {
    const listing = await listDir(dir, true);
    taken = new Set(listing.entries.map((e) => e.name));
  } catch {
    // 读不了就直接用基名，让 create_file 去报真正的错
  }
  if (!taken.has(`${base}.md`)) return `${base}.md`;
  for (let i = 2; i < 1000; i += 1) {
    const name = `${base} ${i}.md`;
    if (!taken.has(name)) return name;
  }
  return `${base} ${Date.now()}.md`;
}

/**
 * 把内存草稿真正写到磁盘上。
 *
 * 时机是「用户敲了第一个字」——不是点新建的那一刻。这样：
 *   · 点新建又什么都没写 → 磁盘上不会多一个空文件
 *   · 写了就立刻落盘 → 不会出现「空白标签里写的内容切走就没了」
 *
 * @returns 落盘成功返回 true；失败会把错误写进 saveStatus
 */
async function materializeDraft(content: string | null): Promise<boolean> {
  const dir = currentFile.pendingDir;
  if (!dir) return false;
  const tab = getActiveTab();
  try {
    // 文件名优先用用户在标题行敲的内容，没敲就用当天日期
    const base = currentFile.draftTitle.trim() || todayName();
    const name = await freeName(dir, sanitizeFileName(base));
    const path = await createNewFile(dir, name);

    // 顺序很关键：**先把内容写进文件，再改 currentFile.path**。
    // path 一改，initFileSync 的 $effect 会从磁盘重新加载，把 dirty 清空。
    // 如果那时候文件还是空的（只 create 没 write），用户写的内容就没了。
    const body = content ?? "";
    await invoke("write_file", { path, content: body });

    currentFile.path = path;
    currentFile.pendingDir = null;
    currentFile.content = body;
    currentFile.dirty = null;
    currentFile.dirtyState = false;
    if (tab) {
      setTabPath(tab.id, path, name);
      setTabDirty(path, false);
    }
    addToRecent(path);
    saveStatus.state = "saved";
    saveStatus.message = "已保存 ✓";
    return true;
  } catch (e) {
    saveStatus.state = "error";
    saveStatus.message = `新建失败：${e}`;
    return false;
  }
}

export async function saveFile(opts: { force?: boolean } = {}): Promise<void> {
  // 草稿还没有路径：只有真的写了内容才创建文件
  if (!currentFile.path) {
    if (!currentFile.pendingDir) return;
    const latest = serializeFlusher ? serializeFlusher() : currentFile.dirty;
    // 「写了东西」= 正文有字 **或** 标题有字。
    // 只判正文的话，用户写完标题就切走，标题会丢——标题是文件名，更不能丢。
    const hasTitle = currentFile.draftTitle.trim().length > 0;
    if ((!latest || !latest.trim()) && !hasTitle) return;
    // materializeDraft 内部已经把内容写进新文件了，不需要再走下面的 write_file
    const ok = await materializeDraft(latest);
    if (!ok) return;
    // 落盘成功后 return：内容已经写进去了，再走下面那套 compare-and-swap
    // 反而会拿刚创建的文件的 mtime 跟磁盘比，可能误判成「外部改过」。
    return;
  }
  // 落盘之后路径一定有了，但 TS 看不出 materializeDraft 的副作用，
  // 取一个局部变量把类型收窄一次。
  const path = currentFile.path;
  if (!path) return;
  if (!currentFile.dirtyState && currentFile.dirty === null) return;

  saveStatus.state = "saving";
  saveStatus.message = "正在保存…";

  try {
    // 保存前强制序列化，拿编辑器**最新**内容——防抖窗口里刚敲的几键
    // 还没进 currentFile.dirty，直接写 dirty 会丢字。
    const latest = serializeFlusher ? serializeFlusher() : currentFile.dirty;
    if (latest === null) {
      saveStatus.state = "idle";
      saveStatus.message = "";
      return;
    }

    // ── compare-and-swap ──
    // 写之前先确认磁盘还是我们上次落盘的样子。
    //
    // 为什么必须有这一步：FSEvents 有上百毫秒的延迟且会合并，所以我们可能
    // 在「agent 改了文件」和「事件通知到达」之间就触发了自动保存（默认只有 1.5s，
    // 打字时经常连发）。旧逻辑只在事件到达时提示冲突，拦不住这个窗口——
    // 用户会看到提示条挂着，而磁盘上的 agent 改动已经被静默覆盖了。
    //
    // force = true 时跳过（用户明确选了「保留我的改动」）。
    if (!opts.force && (await diskDiverged(path, currentFile.content))) {
      saveStatus.state = "idle";
      saveStatus.message = "";
      externalChangeNotice.visible = true;
      externalChangeNotice.path = path;
      externalChangeNotice.kind = "write";
      return;
    }

    await invoke("write_file", {
      path,
      content: latest,
    });
    currentFile.content = latest;
    currentFile.dirty = null;
    currentFile.dirtyState = false;
    setTabDirty(path, false);
    // 落盘成功 = 写之前那个 CAS 检查已确认没冲突，任何残留的提示条都是过时的
    externalChangeNotice.visible = false;
    externalChangeNotice.kind = "";
    // 最近卡片的摘要和修改时间跟着更新（内容在手上，不用重新读盘）
    setPreviewFromContent(path, latest, Date.now());
    // 最近列表排序只记时间，不立刻重排（flush 在下次切换文件/启动时应用）
    touchRecentModified(path, Date.now());
    saveStatus.state = "saved";
    saveStatus.message = "已保存 ✓";

    setTimeout(() => {
      if (saveStatus.state === "saved") {
        saveStatus.state = "idle";
        saveStatus.message = "";
      }
    }, 3000);
  } catch (err) {
    saveStatus.state = "error";
    saveStatus.message = friendlySaveError(err);
  }
}

/**
 * 磁盘内容是否已经不等于「我们上次落盘的内容」。
 *
 * 读失败时返回 false（当作没分叉）——文件被删、权限不足这类问题应该由
 * write_file 自己报错，不该在写入之前就静默拦住让用户一筹莫展。
 */
async function diskDiverged(path: string, base: string): Promise<boolean> {
  try {
    const result = await invoke<{ path: string; content: string }>("read_file", { path });
    // 读的过程中用户可能已经切走了文件，此时的判断没有意义
    if (path !== currentFile.path) return false;
    return result.content !== base;
  } catch {
    return false;
  }
}

/**
 * 立刻把待保存的改动刷进磁盘，并取消还在倒计时的自动保存。
 *
 * 单文件模式换文件前会调它（通过 tabs store 注册的钩子）。
 * 必须先 clearTimeout：否则换完 path 之后旧定时器醒过来，
 * 会拿着**新**文件的路径去写**旧**文件的内容。
 */
async function flushPendingSave(): Promise<void> {
  if (autoSaveTimer) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
  }
  await saveFile();
}

// 把保存能力交给 tabs store。方向是单向的：cathaya → tabs，不构成循环。
registerSaveFlusher(flushPendingSave);

export async function reloadFromDisk(): Promise<void> {
  if (!currentFile.path) return;
  try {
    const result = await invoke<{
      path: string;
      content: string;
      modified?: number;
    }>("read_file", {
      path: currentFile.path,
    });
    currentFile.content = result.content;
    currentFile.dirty = null;
    currentFile.dirtyState = false;
    currentFile.revision++;
    setTabDirty(currentFile.path, false);
    externalChangeNotice.visible = false;
    saveStatus.state = "idle";
    saveStatus.message = "";
    updateCharCount(result.content);
    setPreviewFromContent(currentFile.path, result.content, result.modified);
  } catch (err) {
    saveStatus.state = "error";
    saveStatus.message = `重载失败: ${err}`;
  }
}

export function keepLocalAndOverwriteDisk(): void {
  externalChangeNotice.visible = false;
  externalChangeNotice.kind = "";
  if (currentFile.dirtyState) {
    // force：用户已经明确选了「保留我的」，不要再走一次 CAS 把自己拦住
    saveFile({ force: true });
  }
}

/** 拿编辑器最新内容（导出用）：强制序列化一次，防抖窗口里的几键不丢 */
export function getEditorContent(): string | null {
  return serializeFlusher ? serializeFlusher() : currentFile.dirty;
}

// ===== 自动保存触发 =====

export function triggerAutoSave(delay: number = AUTOSAVE_DELAY): void {
  if (autoSaveTimer) clearTimeout(autoSaveTimer);
  if (!currentFile.dirtyState) return;

  if (delay <= 0) {
    saveFile();
  } else {
    autoSaveTimer = setTimeout(() => {
      saveFile();
    }, delay);
  }
}

// ===== 字符统计 =====

export function updateCharCount(text: string): void {
  const chars = text.length;
  const chineseChars = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
  const englishWords = (text.match(/[a-zA-Z]+/g) || []).length;
  const numbers = (text.match(/\d+/g) || []).length;
  charCount.chars = chars;
  charCount.words = chineseChars + englishWords + numbers;
}

// ===== 编辑器脏状态（TiptapEditor 调用） =====

/**
 * 实时置脏（O(1)）：编辑器每次 onUpdate 调它，不序列化、不比内容。
 * 只负责"有未保存改动"这个布尔事实，tab 的小圆点靠它点亮。
 */
export function markDirtyTick(): void {
  // 草稿（path === null）同样要置脏——否则新建后写正文永远不触发落盘。
  // setTabDirty 需要 path，草稿没有，跳过即可。
  if (!currentFile.dirtyState) {
    currentFile.dirtyState = true;
    if (currentFile.path) setTabDirty(currentFile.path, true);
  }
}

/**
 * 序列化完成后提交内容（编辑器防抖调用，保存前也会被强制调用一次）。
 *
 * 和旧 markDirty 一样：内容回到磁盘版本时置回 null 并熄灭脏标志。
 * 注意：这里**不**管 dirtyState 的置位（那是 markDirtyTick 的事），
 * 只在"内容 == 磁盘内容"这种特殊情况下降级成不脏。
 */
export function commitSerialized(content: string): void {
  // 草稿（path === null）也要记录内容和字数——否则新建后写正文
  // 既不落盘、右下角字数也一直是 0。
  updateCharCount(content);
  if (!currentFile.path) {
    if (content !== currentFile.content) currentFile.dirty = content;
    return;
  }
  if (content !== currentFile.content) {
    currentFile.dirty = content;
  } else {
    // 用户把内容改回了磁盘版本：dirty 字符串和脏标志一起清
    currentFile.dirty = null;
    currentFile.dirtyState = false;
    setTabDirty(currentFile.path, false);
  }
}

// ===== 清理 =====

export function cleanup(): void {
  if (unlistenFileChanged) {
    unlistenFileChanged();
    unlistenFileChanged = null;
  }
  if (autoSaveTimer) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
  }
}
