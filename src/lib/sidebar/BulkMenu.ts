// 批量右键菜单项生成。
//
// 当用户在侧边栏选中多项后右键，菜单变成批量操作版本。
// 区域 1（最近）额外支持「从列表移除」和「置顶/取消置顶」；
// 区域 2（文件夹）只支持删除和移动。

import { togglePinned, removeFromRecent } from "../stores/sidebar.svelte";
import { selection, clearSelection, selectedCount } from "../stores/selection.svelte";
import { doTrashMany, doMoveToMany, doDeletePermanentlyMany, doCopyMany } from "./fileops";
import { SEP, type MenuItem } from "./menu";

/** 区域 1 的批量菜单 */
export function recentBulkMenu(): MenuItem[] {
  const paths = [...selection.recent.selected];
  return [
    { label: `${paths.length} 项`, disabled: true, onClick: () => {} },
    SEP,
    { label: "移动到…", onClick: () => { void doMoveToMany(paths); clearSelection("recent"); } },
    { label: "创建副本", onClick: () => { void doCopyMany(paths); clearSelection("recent"); } },
    { label: "置顶", onClick: () => { paths.forEach((p) => togglePinned(p)); clearSelection("recent"); } },
    SEP,
    { label: "从列表移除", onClick: () => { paths.forEach((p) => removeFromRecent(p)); clearSelection("recent"); } },
    {
      label: "移到废纸篓",
      danger: true,
      onClick: () => {
        void doTrashMany(paths).then((ok) => {
          // 成功的从选中态移除，失败的保留
          if (ok > 0) clearSelection("recent");
        });
      },
      alt: {
        label: "永久删除",
        danger: true,
        onClick: () => {
          void doDeletePermanentlyMany(paths).then((ok) => {
            if (ok > 0) clearSelection("recent");
          });
        },
      },
    },
  ];
}

/** 区域 2 的批量菜单 */
export function foldersBulkMenu(): MenuItem[] {
  const paths = [...selection.folders.selected];
  return [
    { label: `${paths.length} 项`, disabled: true, onClick: () => {} },
    SEP,
    { label: "移动到…", onClick: () => { void doMoveToMany(paths); clearSelection("folders"); } },
    { label: "创建副本", onClick: () => { void doCopyMany(paths); clearSelection("folders"); } },
    SEP,
    {
      label: "移到废纸篓",
      danger: true,
      onClick: () => {
        void doTrashMany(paths).then((ok) => {
          if (ok > 0) clearSelection("folders");
        });
      },
      alt: {
        label: "永久删除",
        danger: true,
        onClick: () => {
          void doDeletePermanentlyMany(paths).then((ok) => {
            if (ok > 0) clearSelection("folders");
          });
        },
      },
    },
  ];
}
