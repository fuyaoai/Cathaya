import { mount } from "svelte";
import App from "./App.svelte";
import ErrorOverlay from "./ErrorOverlay.svelte";
import "./styles/global.css";

// 挂载 ErrorOverlay 在最外层
const overlay = mount(ErrorOverlay, {
  target: document.body,
});

// 挂载 App 到 #app
let app: ReturnType<typeof mount> | null = null;
try {
  app = mount(App, {
    target: document.getElementById("app")!,
  });
} catch (e) {
  // 让 ErrorOverlay 显示
  console.error((e as Error).message + "\n" + (e as Error).stack);
}

export default app;
