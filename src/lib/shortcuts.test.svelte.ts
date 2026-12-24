// 字号快捷键（⌘+ / ⌘- / ⌘0）回归测试。
// 钉住：三档步进到端点停住不环绕；三个键都 preventDefault 并改到 settings.fontScale
// （⌘= 与 ⌘⇧= 的键值分别是 "=" 和 "+"，两个都要认）。

import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => Promise.resolve(null),
  listen: () => Promise.resolve(() => {}),
}));

import { onGlobalKeydown, type ShortcutActions } from "./shortcuts";
import { settings, stepFontScale, type FontScale } from "./stores/settings.svelte";

// 字号分支不触碰 actions，只用到 settingsOpen
const actions = {
  settingsOpen: () => false,
  anyOverlayOpen: () => false,
} as unknown as ShortcutActions;

function press(key: string, shiftKey = false): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { key, metaKey: true, shiftKey, cancelable: true });
  onGlobalKeydown(e, actions);
  return e;
}

describe("字号缩放快捷键", () => {
  beforeEach(() => {
    settings.fontScale = "medium";
  });

  it("stepFontScale 两端夹住不环绕", () => {
    expect(stepFontScale("small", -1)).toBe("small");
    expect(stepFontScale("large", 1)).toBe("large");
    expect(stepFontScale("medium", 1)).toBe("large");
    expect(stepFontScale("medium", -1)).toBe("small");
  });

  it("stepFontScale 非法档位落回中号", () => {
    expect(stepFontScale("bogus" as FontScale, 1)).toBe("medium");
    expect(stepFontScale("bogus" as FontScale, -1)).toBe("medium");
  });

  it("⌘= / ⌘+ 放大，⌘- 缩小，⌘0 回中号，且都拦掉默认行为", () => {
    expect(press("=").defaultPrevented).toBe(true);
    expect(settings.fontScale).toBe("large");
    press("+", true);
    expect(settings.fontScale).toBe("large"); // 已到端点，停住
    press("-");
    expect(settings.fontScale).toBe("medium");
    press("-");
    expect(settings.fontScale).toBe("small");
    press("0");
    expect(settings.fontScale).toBe("medium");
  });
});
