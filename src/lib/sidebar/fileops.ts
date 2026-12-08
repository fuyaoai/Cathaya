// 侧边栏的文件操作。
//
// 为什么单独一个文件：同一批操作（删除/副本/重命名）在「最近」区和「文件夹」区
// 都要用，右键菜单和快捷键也都要用。放在这里，四个调用点共享同一份行为，
// 免得「右键删除进废纸篓、快捷键删除却永久删」这种不一致。
//
// 统一约定：
//   - 所有操作自己 catch，失败弹 error toast，不往外抛
//   - 涉及路径变化的，负责把「打开着的标签」和「最近列表」一起修好

import { confirm, open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";

import {
  baseName,
  copyFile,
  createNewDir,
  createNewFile,
  deletePathPermanently,
  parentOf,
  renamePath,
  trashPath,
} from "../stores/sidebar.svelte";
import { showError, showToast } from "../stores/toast.svelte";
import { closeTabByPath, renameTabTitle } from "../stores/tabs.svelte";
import { removePreview, renamePreview } from "../stores/recentPreview.svelte";

/** 打开访达的废纸篓，用它自带的「放回原处」来恢复 */
async function openTrash(): Promise<void> {
  try {
    await invoke("open_trash");
  } catch {
    // 打不开就算了，提示条本身已经告诉用户东西在废纸篓里
  }
}

/**
 * 默认删除：挪进废纸篓。
 *
 * 刻意**不弹二次确认**（PRD D1）——东西还在废纸篓里，弹窗只是噪音。
 * 代价是必须有事后反馈，所以这里一定要出提示条。
 */
export async function doTrash(path: string): Promise<boolean> {
  try {
    await trashPath(path);
    closeTabByPath(path);
    removePreview(path);
    showToast(`已移到废纸篓：${baseName(path)}`, {
      label: "打开废纸篓",
      run: () => void openTrash(),
    });
    return true;
  } catch (e) {
    showError(`移到废纸篓失败：${String(e)}`);
    return false;
  }
}

/** 批量版本，只出一条汇总提示 */
export async function doTrashMany(paths: string[]): Promise<number> {
  let ok = 0;
  const failed: string[] = [];
  for (const p of paths) {
    try {
      await trashPath(p);
      closeTabByPath(p);
      removePreview(p);
      ok += 1;
    } catch {
      failed.push(baseName(p));
    }
  }
  if (ok > 0) {
    showToast(`已移到废纸篓 ${ok} 项`, {
      label: "打开废纸篓",
      run: () => void openTrash(),
    });
  }
  if (failed.length > 0) {
    showError(`有 ${failed.length} 项失败：${failed.join("、")}`);
  }
  return ok;
}

/** 批量移动到同一目录。返回成功数。 */
export async function doMoveToMany(paths: string[], targetDir?: string): Promise<number> {
  let dir = targetDir;
  if (!dir) {
    const picked = await open({
      directory: true,
      multiple: false,
      title: `把 ${paths.length} 项移动到…`,
    });
    if (typeof picked !== "string") return 0;
    dir = picked;
  }

  let ok = 0;
  const failed: string[] = [];
  for (const p of paths) {
    const dest = `${dir.replace(/\/$/, "")}/${baseName(p)}`;
    if (dest === p) {
      ok += 1;
      continue;
    }
    try {
      await renamePath(p, dest);
      renameTabTitle(p, dest);
      renamePreview(p, dest);
      ok += 1;
    } catch {
      failed.push(baseName(p));
    }
  }
  if (ok > 0) showToast(`已移动 ${ok} 项到 ${baseName(dir)}`);
  if (failed.length > 0) showError(`有 ${failed.length} 项失败：${failed.join("、")}`);
  return ok;
}

/** 批量创建副本。返回成功数。 */
export async function doCopyMany(paths: string[]): Promise<number> {
  let ok = 0;
  const failed: string[] = [];
  for (const p of paths) {
    try {
      await copyFile(p);
      ok += 1;
    } catch {
      failed.push(baseName(p));
    }
  }
  if (ok > 0) showToast(`已创建 ${ok} 份副本`);
  if (failed.length > 0) showError(`有 ${failed.length} 项失败：${failed.join("、")}`);
  return ok;
}

/**
 * 批量永久删除：弹一次确认，逐条执行。
 */
export async function doDeletePermanentlyMany(paths: string[]): Promise<number> {
  const ok = await confirm(
    `永久删除 ${paths.length} 项？此操作无法撤销，也不进废纸篓。`,
    { title: "永久删除", kind: "warning", okLabel: "永久删除", cancelLabel: "取消" },
  );
  if (!ok) return 0;

  let success = 0;
  const failed: string[] = [];
  for (const p of paths) {
    try {
      await deletePathPermanently(p);
      closeTabByPath(p);
      removePreview(p);
      success += 1;
    } catch {
      failed.push(baseName(p));
    }
  }
  if (success > 0) showToast(`已永久删除 ${success} 项`);
  if (failed.length > 0) showError(`有 ${failed.length} 项失败：${failed.join("、")}`);
  return success;
}

/**
 * 永久删除：这个**必须**确认，因为真的找不回来了。
 * 用 Tauri 的原生对话框，不用浏览器 confirm()。
 */
export async function doDeletePermanently(path: string): Promise<boolean> {
  const name = baseName(path);
  const ok = await confirm(`永久删除「${name}」？此操作无法撤销，也不进废纸篓。`, {
    title: "永久删除",
    kind: "warning",
    okLabel: "永久删除",
    cancelLabel: "取消",
  });
  if (!ok) return false;
  try {
    await deletePathPermanently(path);
    closeTabByPath(path);
    removePreview(path);
    showToast(`已永久删除：${name}`);
    return true;
  } catch (e) {
    showError(`永久删除失败：${String(e)}`);
    return false;
  }
}

/** 创建副本，返回新路径（失败返回 null） */
export async function doCopy(path: string): Promise<string | null> {
  try {
    const newPath = await copyFile(path);
    showToast(`已创建副本：${baseName(newPath)}`);
    return newPath;
  } catch (e) {
    showError(`创建副本失败：${String(e)}`);
    return null;
  }
}

/**
 * 重命名（同目录内改名）。newName 是**文件名**，不是完整路径。
 * 返回新路径，失败返回 null。
 */
export async function doRename(path: string, newName: string): Promise<string | null> {
  const parent = parentOf(path);
  if (!parent) {
    showError("无法重命名根路径");
    return null;
  }
  const newPath = `${parent}/${newName}`;
  if (newPath === path) return path;
  try {
    await renamePath(path, newPath);
    renameTabTitle(path, newPath);
    renamePreview(path, newPath);
    return newPath;
  } catch (e) {
    showError(`重命名失败：${String(e)}`);
    return null;
  }
}

/** 在 parent 下新建文件夹，返回新路径 */
export async function doCreateDir(parent: string, name: string): Promise<string | null> {
  try {
    return await createNewDir(parent, name);
  } catch (e) {
    showError(`新建文件夹失败：${String(e)}`);
    return null;
  }
}

/** 在 parent 下新建文件（没写扩展名就补 .md），返回新路径 */
export async function doCreateFile(parent: string, name: string): Promise<string | null> {
  try {
    return await createNewFile(parent, name);
  } catch (e) {
    showError(`新建文件失败：${String(e)}`);
    return null;
  }
}

/**
 * 移动到某个目录。返回新路径，取消或失败返回 null。
 *
 * 现在走系统目录选择器。PRD §3.1.3-A ② 想要的是「已导入文件夹 + 最近去过的
 * 3 个位置」的轻量选择器，那个等选中态模型做完再补——系统选择器功能上是等价的，
 * 只是多两次点击，先能用。
 */
export async function doMoveTo(path: string, targetDir?: string): Promise<string | null> {
  let dir = targetDir;
  if (!dir) {
    const picked = await open({
      directory: true,
      multiple: false,
      title: `把「${baseName(path)}」移动到…`,
      defaultPath: parentOf(path) || undefined,
    });
    if (typeof picked !== "string") return null;
    dir = picked;
  }

  const dest = `${dir.replace(/\/$/, "")}/${baseName(path)}`;
  if (dest === path) return path;

  try {
    await renamePath(path, dest);
    renameTabTitle(path, dest);
    renamePreview(path, dest);
    showToast(`已移动到 ${baseName(dir)}`);
    return dest;
  } catch (e) {
    showError(`移动失败：${String(e)}`);
    return null;
  }
}
