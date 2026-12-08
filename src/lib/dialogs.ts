// 系统对话框的统一入口。
//
// 「选文件夹加进侧边栏」这个流程此前在 App / Sidebar / QuickOpen 里各写了一遍
// （一样的 open 参数、一样的 addFolder），现在收到这里，三处共用。
import { open } from "@tauri-apps/plugin-dialog";
import { addFolder } from "./stores/sidebar.svelte";

/** 弹系统目录选择框，选中就加进侧边栏。返回是否真的加了（用户取消 = false）。 */
export async function pickAndAddFolder(title = "选择文件夹"): Promise<boolean> {
  const selected = await open({
    directory: true,
    multiple: false,
    title,
  });
  if (typeof selected === "string") {
    await addFolder(selected);
    return true;
  }
  return false;
}

/** 弹系统文件选择框挑一个可打开的文件，返回路径（取消 = null）。 */
export async function pickOpenFile(): Promise<string | null> {
  const selected = await open({
    multiple: false,
    filters: [
      { name: "Markdown", extensions: ["md", "markdown", "mdx"] },
      { name: "HTML", extensions: ["html", "htm"] },
      { name: "纯文本", extensions: ["txt", "text"] },
    ],
  });
  return typeof selected === "string" ? selected : null;
}
