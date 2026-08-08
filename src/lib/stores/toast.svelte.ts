// 轻量提示条（toast）。
//
// 用途：文件操作做完了要给个回音，但又不该弹模态框打断人。
// 典型场景是删除——PRD D1 决定「进废纸篓不弹二次确认」，那就必须有个
// 事后反馈，否则用户按了 ⌘⌫ 之后不知道发生了什么。
//
// 关于「撤销」的实情：`trash` crate 在 macOS 上不提供 restore
// （它的 os_limited 模块被 cfg 排除了 macOS/iOS/Android），所以我们**做不到**
// app 内一键撤销。诚实的做法是给一个「打开废纸篓」的入口，让用户用访达
// 自带的「放回原处」。不做假的撤销按钮。

export type ToastAction = {
  label: string;
  run: () => void;
};

export type Toast = {
  id: number;
  message: string;
  kind: "info" | "error";
  action?: ToastAction;
};

export const toasts = $state<{ list: Toast[] }>({ list: [] });

let nextId = 1;
const timers = new Map<number, ReturnType<typeof setTimeout>>();

const DURATION = { info: 4000, error: 7000 } as const;

function push(message: string, kind: Toast["kind"], action?: ToastAction): void {
  const id = nextId++;
  toasts.list = [...toasts.list, { id, message, kind, action }];
  timers.set(
    id,
    setTimeout(() => dismissToast(id), DURATION[kind]),
  );
}

export function showToast(message: string, action?: ToastAction): void {
  push(message, "info", action);
}

export function showError(message: string): void {
  push(message, "error");
}

export function dismissToast(id: number): void {
  const t = timers.get(id);
  if (t) {
    clearTimeout(t);
    timers.delete(id);
  }
  toasts.list = toasts.list.filter((x) => x.id !== id);
}
