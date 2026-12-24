// 侧边栏内「拖到文件夹上」的移动（PRD §3.1.3-A ②）。
//
// 分两半，因为两半的性质不一样：
// - `planSidebarMove` / `moveDestOf`：**纯函数**，只做落点判定，不碰文件系统。
//   规则有 4 条互斥分支（拖到自己 / 拖进自己 / 拖回原处 / 同名冲突），
//   塞进 Svelte 事件处理器里既没法单测，也容易漏掉「拖进自己子目录」
//   这种会把目录搬进自己肚子里的破坏性操作。
// - `doDragMoveTo`：把判定结果接到既有的 `doMoveTo` 上。执行那一半**不重写**——
//   rename_path 调用、标签标题修正、最近列表修正、目录缓存失效全在 doMoveTo 里，
//   再写一份就是两份会各自漂移的实现。
//
// 为什么不在 sidebar store 里加这个动作：store 已经被 tabs store 反向依赖
// （tabs.svelte.ts import 了 flushRecentOrder），store 再 import fileops
// 就是循环依赖。fileops / dragMove 这一层才是文件操作的归属地。

import { baseName, parentOf } from "../stores/sidebar.svelte";
import { showToast } from "../stores/toast.svelte";
import { invoke } from "@tauri-apps/api/core";

import { doMoveTo } from "./fileops";

export type MovePlan =
  | { kind: "move"; to: string }
  /** 拖回它本来就在的目录：什么都不做（不是错误，也不是拒绝） */
  | { kind: "noop"; reason: "same-parent" }
  | { kind: "reject"; reason: "self" | "into-self" | "exists" };

/** 目标路径 = 目标目录 + 原文件名 */
export function moveDestOf(fromPath: string, targetDir: string): string {
  return `${targetDir.replace(/\/+$/, "")}/${baseName(fromPath)}`;
}

/**
 * 判定这次拖拽该做什么。
 *
 * `destExists` 由调用方探好传进来（纯函数不碰文件系统，也就好单测）。
 * 判定顺序有意义：先排除"搬进自己肚子里"，再谈"是不是白搬一趟"。
 */
export function planSidebarMove(
  fromPath: string,
  targetDir: string,
  opts: { destExists: boolean },
): MovePlan {
  if (targetDir === fromPath) return { kind: "reject", reason: "self" };
  // 拖进自己的子孙目录 = 把目录搬进自己肚子里，文件系统层面要么失败要么造出环
  if (targetDir.startsWith(fromPath + "/")) {
    return { kind: "reject", reason: "into-self" };
  }
  if (parentOf(fromPath) === targetDir) return { kind: "noop", reason: "same-parent" };
  // rename_path 本身也拒覆盖（Rust 侧 rename_refuses_to_clobber_existing 有测），
  // 这里提前判一次是为了把"红字报错"换成一句中性提示
  if (opts.destExists) return { kind: "reject", reason: "exists" };
  return { kind: "move", to: moveDestOf(fromPath, targetDir) };
}

/**
 * 拖拽落点执行：判定 → 移动。返回新路径；拒绝 / no-op / 失败返回 null。
 *
 * 拒绝时只出中性提示条，不弹对话框（拖错一下不代表用户想做破坏性操作）。
 */
export async function doDragMoveTo(
  path: string,
  targetDir: string,
): Promise<string | null> {
  // 目标目录里有没有同名条目。探测失败按"不存在"处理：让 rename_path 这个
  // 真正的权威去判，不因为一次 IPC 抖动拦住一次本来合法的移动。
  const destExists = await invoke<boolean>("file_exists", {
    path: moveDestOf(path, targetDir),
  }).catch(() => false);

  const plan = planSidebarMove(path, targetDir, { destExists });
  if (plan.kind === "noop") return null;
  if (plan.kind === "reject") {
    // 拖到自己身上当作没发生——最常见的误拖，提示反而吵
    if (plan.reason !== "self") {
      showToast(
        plan.reason === "into-self"
          ? "不能把文件夹移动到它自己的子文件夹里"
          : `「${baseName(targetDir)}」里已有同名条目，未移动`,
      );
    }
    return null;
  }
  return doMoveTo(path, targetDir);
}