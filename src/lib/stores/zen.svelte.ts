// 沉浸模式（Zen / PRD §3.1.5）的开关状态。
//
// 刻意不持久化：上次退出时在沉浸里、这次打开还在沉浸里，第一眼会以为
// 应用坏了（界面全没了）。沉浸是"这一次的写作状态"，不是偏好设置。
//
// 进入/退出途径：
//   - ⌘⇧Z 切换（焦点在编辑器里时让位给 redo，见 shortcuts.ts）
//   - Esc / ⌘. 退出（PRD 拍板的兜底退出键）
//   - 命令面板「进入/退出沉浸模式」
export const zen = $state({ active: false });

export function setZen(active: boolean): void {
  zen.active = active;
}

export function toggleZen(): void {
  zen.active = !zen.active;
}
