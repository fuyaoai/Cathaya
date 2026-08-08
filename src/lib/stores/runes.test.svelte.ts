// Runes 探针 —— 这个测试存在的唯一目的是防止「测试全绿但一行都没跑」。
//
// 起因：vitest 配 environment: "node" 的时候，vite-plugin-svelte 会用
// generate: "server" 编译 .svelte.ts，那个模式下 $effect **直接编译成空**。
// 于是所有依赖 $effect 的测试都会「通过」，因为断言的那些副作用根本没发生过。
// 我第一版配置就踩了这个，是靠这个探针发现的。
//
// 只要这个测试还绿着，就说明 runes 真的在跑，别的测试的绿才有意义。
// 它挂了先去看 vitest.config.ts 的 environment / ssr.resolve.conditions。

import { describe, expect, it } from "vitest";
import { flushSync } from "svelte";

describe("runes 探针", () => {
  it("$effect 真的会跑，而且依赖变化会重跑", () => {
    const s = $state({ n: 0 });
    const seen: number[] = [];
    const cleanup = $effect.root(() => {
      $effect(() => {
        seen.push(s.n);
      });
    });
    flushSync();
    s.n = 1;
    flushSync();
    cleanup();
    expect(seen).toEqual([0, 1]);
  });
});
