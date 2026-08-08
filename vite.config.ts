import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";

// Tauri 期望固定端口 1420
const host = process.env.TAURI_DEV_HOST;

export default defineConfig(async () => ({
  plugins: [svelte()],

  // 防止 Vite 清掉 Tauri 注入的环境变量
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    // 同时监听 IPv4 + IPv6（localhost 解析）
    host: host || "127.0.0.1",
    // Vite 6 在 macOS 上同时绑 IPv6 才会走 ::1
    // Tauri 2 用 localhost 解析可能走 IPv6
    // 加 strictPort + 不阻止 IPv6 监听
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 告诉 Vite 忽略 src-tauri（Rust 部分单独编译）
      ignored: ["**/src-tauri/**"],
    },
  },
}));
