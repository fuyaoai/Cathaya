// 右键菜单的数据结构。
//
// 单独放一个 .ts 而不是写在 ContextMenu.svelte 里：Svelte 5 的组件实例脚本
// 不能 `export type`，而这些类型多个调用点都要用来标注自己的菜单数组。

export type MenuItemVariant = {
  label: string;
  onClick: () => void;
  danger?: boolean;
  shortcut?: string;
};

export type MenuEntry = {
  type?: "item";
  label: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
  shortcut?: string;
  /** 按住 ⌥ 时这一项原地换成它（比如「移到废纸篓」→「永久删除」） */
  alt?: MenuItemVariant;
};

export type MenuSeparator = { type: "separator" };

export type MenuItem = MenuEntry | MenuSeparator;

export const SEP: MenuSeparator = { type: "separator" };
