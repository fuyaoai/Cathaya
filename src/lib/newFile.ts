// 「新建文件」流程（从 App.svelte 抽出）。
//
// 摩擦点在「存哪」。每次弹保存对话框太烦，所以引入 settings.defaultSaveDir：
// 设过一次之后，点新建 = 直接在那个文件夹里建一个「未命名.md」并打开，零对话框。
// 第一次点（还没设过）才让选一次文件夹，并把它记成默认值——
// 而不是报错说"你得先去设置里配一下"。
import { open } from "@tauri-apps/plugin-dialog";

import { baseName, listDir } from "./stores/sidebar.svelte";
import { settings, setSetting } from "./stores/settings.svelte";
import { showToast } from "./stores/toast.svelte";
import { newTab } from "./stores/tabs.svelte";
import { pickAndAddFolder } from "./dialogs";

/**
 * 在 dir 里找一个没被占用的「未命名.md」/「未命名 2.md」…
 *
 * create_file 遇到同名会直接报错（不覆盖，见 lib.rs create_file_inner），
 * 所以这里先读一遍目录挑好名字，而不是靠 try/catch 试错。
 * listDirFn 参数只为测试注入，生产调用不用传。
 */
export async function freeUntitledName(
  dir: string,
  listDirFn: (path: string, force?: boolean) => Promise<{ entries: { name: string }[] }> = listDir,
): Promise<string> {
  let taken = new Set<string>();
  try {
    const listing = await listDirFn(dir, true);
    taken = new Set(listing.entries.map((e) => e.name));
  } catch {
    // 目录读不了就直接用基础名，让 create_file 去报真正的错
  }
  if (!taken.has("未命名.md")) return "未命名.md";
  for (let i = 2; i < 1000; i += 1) {
    const name = `未命名 ${i}.md`;
    if (!taken.has(name)) return name;
  }
  // 一个目录里 1000 个未命名文件属于不该发生的情况，用时间戳兜底
  return `未命名 ${Date.now()}.md`;
}

/**
 * 新建文档（⌘N / 顶栏 ＋ / 欢迎页主按钮）。
 *
 * 2026-12-09 改：**不再一上来就在磁盘上建「未命名 3.md」**。
 * 那会在用户点几次新建、又都没写东西之后，留下一堆空文件，
 * 而且删掉一个下次又复用同一个编号，看着像"我只建了一次怎么编号在跳"。
 *
 * 现在的模型：先开一个内存草稿（tab.path === null，记着 pendingDir），
 * 用户真的敲了字，cathaya store 的 saveFile 才把它落盘（文件名用当天日期）。
 *
 * @param dir 指定落盘目录；不传就用 settings.defaultSaveDir
 */
export async function createAndOpenNewFile(dir?: string): Promise<void> {
  let target = dir ?? settings.defaultSaveDir;

  if (!target) {
    const picked = await open({
      directory: true,
      multiple: false,
      title: "选择新建文件的默认存储位置",
    });
    if (typeof picked !== "string") return; // 用户取消，什么都不做
    target = picked;
    setSetting("defaultSaveDir", target);
    showToast(`默认存储位置已设为「${baseName(target)}」，以后新建直接存这里`);
  }

  newTab(null, { pendingDir: target });
}

/** 欢迎页「添加文件夹到侧边栏」：选中后给一句确认。 */
export async function addFolderFromWelcome(): Promise<void> {
  await pickAndAddFolder();
}
