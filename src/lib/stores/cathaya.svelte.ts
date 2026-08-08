// Cathaya 编辑器状态（全局 Svelte store）
// P3: 接入 tabs 系统——currentFile / openFile 全部按"当前激活标签"工作

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { addToRecent } from "./sidebar.svelte";
import {
  getActiveTab,
  tabs,
  setTabDirty,
  closeTabByPath,
  registerSaveFlusher,
  type Tab,
} from "./tabs.svelte";

// 当前打开的文件（从 activeTab 派生）
export const currentFile = $state<{
  path: string | null;
  content: string; // 磁盘上的原始内容
  dirty: string | null; // 用户当前编辑的内容（null = 没改动）
  revision: number; // 每次「内容来自磁盘」就 +1，编辑器靠它判断要不要重灌
}>({
  path: null,
  content: "",
  dirty: null,
  revision: 0,
});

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

// ===== 内部：currentFile 跟 activeTab 同步 =====

// 当 activeTab 变化时，加载对应文件
// 注意：$effect 只能在组件初始化期间创建，所以包成函数由 App.svelte 调用
export function initFileSync(): void {
  $effect(() => {
    const tab = getActiveTab();
    // 取消旧监听
    if (unlistenFileChanged) {
      unlistenFileChanged();
      unlistenFileChanged = null;
    }
    invoke("unwatch_file").catch(() => {});

    if (!tab) {
      // 没有标签
      currentFile.path = null;
      currentFile.content = "";
      currentFile.dirty = null;
      charCount.chars = 0;
      charCount.words = 0;
      externalChangeNotice.visible = false;
      return;
    }

    if (tab.path) {
      // 有路径：读 + 监听
      loadFile(tab.path);
    } else {
      // 空白标签
      currentFile.path = null;
      currentFile.content = "";
      currentFile.dirty = null;
      charCount.chars = 0;
      charCount.words = 0;
    }
  });
}

async function loadFile(path: string): Promise<void> {
  try {
    const result = await invoke<{ path: string; content: string }>("read_file", { path });
    currentFile.path = result.path;
    currentFile.content = result.content;
    currentFile.dirty = null;
    currentFile.revision++;
    saveStatus.state = "idle";
    saveStatus.message = "";
    updateCharCount(result.content);

    addToRecent(result.path);

    // 监听变化
    unlistenFileChanged = await listen<{ path: string; kind: string }>(
      "file-changed",
      (event) => {
        void handleFileChanged(event.payload);
      },
    );

    await invoke("watch_file", { path });
  } catch (err) {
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

  if (currentFile.dirty === null) {
    // 本地没改动，直接跟上磁盘（内容已经读到了，不用再读一遍）
    currentFile.content = disk;
    currentFile.revision++;
    updateCharCount(disk);
  } else {
    // 本地有改动 + 磁盘也变了 = 真冲突，这才该问用户
    externalChangeNotice.visible = true;
    externalChangeNotice.path = payload.path;
    externalChangeNotice.kind = payload.kind;
  }
}

// ===== 公共 API =====

export async function saveFile(): Promise<void> {
  if (!currentFile.path || currentFile.dirty === null) return;

  saveStatus.state = "saving";
  saveStatus.message = "正在保存…";

  try {
    await invoke("write_file", {
      path: currentFile.path,
      content: currentFile.dirty,
    });
    currentFile.content = currentFile.dirty;
    currentFile.dirty = null;
    setTabDirty(currentFile.path, false);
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
    saveStatus.message = `保存失败: ${err}`;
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
    const result = await invoke<{ path: string; content: string }>("read_file", {
      path: currentFile.path,
    });
    currentFile.content = result.content;
    currentFile.dirty = null;
    currentFile.revision++;
    setTabDirty(currentFile.path, false);
    externalChangeNotice.visible = false;
    saveStatus.state = "idle";
    saveStatus.message = "";
    updateCharCount(result.content);
  } catch (err) {
    saveStatus.state = "error";
    saveStatus.message = `重载失败: ${err}`;
  }
}

export function keepLocalAndOverwriteDisk(): void {
  externalChangeNotice.visible = false;
  if (currentFile.dirty !== null) {
    triggerAutoSave(0);
  }
}

// ===== 自动保存触发 =====

export function triggerAutoSave(delay: number = AUTOSAVE_DELAY): void {
  if (autoSaveTimer) clearTimeout(autoSaveTimer);
  if (currentFile.dirty === null) return;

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

// 标记当前文件 dirty（编辑器 onUpdate 调用）
export function markDirty(content: string): void {
  if (!currentFile.path) return;
  if (content !== currentFile.content) {
    currentFile.dirty = content;
    setTabDirty(currentFile.path, true);
  } else {
    currentFile.dirty = null;
    setTabDirty(currentFile.path, false);
  }
}

// 重置当前文件 dirty（保存成功后或重载后）
export function clearDirty(): void {
  if (currentFile.path) {
    currentFile.dirty = null;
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

// 文件被删的回调（由 sidebar 调用）
export function onFileDeleted(path: string): void {
  closeTabByPath(path);
}
