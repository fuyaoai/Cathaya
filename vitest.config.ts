// 测试配置单独一份，不塞进 vite.config.ts。
//
// 原因：测试需要 resolve.conditions = ["browser"]（svelte 的 node 导出是 SSR 版本，
// 里面的 $effect 根本不会跑），但这个条件写进 vite.config.ts 就会一起影响
// 生产构建。分开写，两边互不干扰。
//
// 测试文件必须叫 *.test.svelte.ts：只有 .svelte.ts 后缀才会被
// vite-plugin-svelte 当成 rune 模块编译，否则 $state / $effect 会被当成
// 未定义的全局函数直接报错。

import { defineConfig } from "vitest/config";
import { svelte } from "@sveltejs/vite-plugin-svelte";

export default defineConfig({
  plugins: [svelte()],
  resolve: {
    conditions: ["browser"],
  },
  // vitest 是走 Vite 的 SSR 管线加载模块的，所以真正生效的是 ssr.resolve.conditions。
  // 只写上面那个 resolve.conditions 不够——svelte 会解析到 server 导出，
  // 那个版本里 $effect 是空实现，测试会「全部通过但什么都没测」。
  ssr: {
    resolve: {
      conditions: ["browser"],
    },
  },
  test: {
    include: ["src/**/*.test.svelte.ts"],
    // 必须是 DOM 环境（不是因为测试要用 DOM，而是 vitest 靠 environment
    // 决定走 web 还是 ssr 转换管线）。environment: "node" 会让
    // vite-plugin-svelte 用 generate: "server" 编译 .svelte.ts，
    // 那个模式下 $effect 直接编译成空——测试会全绿但一行都没真的跑。
    environment: "jsdom",
  },
});
