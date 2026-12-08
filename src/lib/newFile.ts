// 「新建文件」流程（从 App.svelte 抽出）。
//
// 摩擦点在「存哪」。每次弹保存对话框太烦，所以引入 settings.defaultSaveDir：
// 设过一次之后，点新建 = 直接在那个文件夹里建一个「未命名.md」并打开，零对话框。
// 第一次点（还没设过）才让选一次文件夹，并把它记成默认值——
// 而不是报错说"你得先去设置里配一下"。
import { open } from "@tauri-apps/plugin-dialog";

import { baseName, createNewFile, listDir } from "./stores/sidebar.svelte";
import { settings, setSetting } from "./stores/settings.svelte";
import { showToast } from "./stores/toast.svelte";
import { openFileInTab } from "./stores/tabs.svelte";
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

/** ⌘N / 顶栏 ＋ / 欢迎页主按钮的共同入口。 */
export async function createAndOpenNewFile(): Promise<void> {
  let dir = settings.defaultSaveDir;

  if (!dir) {
    const picked = await open({
      directory: true,
      multiple: false,
      title: "选择新建文件的默认存储位置",
    });
    if (typeof picked !== "string") return; // 用户取消，什么都不做
    dir = picked;
    setSetting("defaultSaveDir", dir);
    showToast(`默认存储位置已设为「${baseName(dir)}」，以后新建直接存这里`);
  }

  try {
    const path = await createNewFile(dir, await freeUntitledName(dir));
    await openFileInTab(path);
  } catch (e) {
    // 最常见的原因是默认目录被删/改名了。提示里点明这一点，
    // 否则用户只会看到一句"新建失败"不知道该去哪改。
    showToast(`新建失败：${e}。可在设置里改默认存储位置`);
  }
}

/** 欢迎页「添加文件夹到侧边栏」：选中后给一句确认。 */
export async function addFolderFromWelcome(): Promise<void> {
  await pickAndAddFolder();
}
