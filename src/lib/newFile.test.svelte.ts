// freeUntitledName 的行为测试：挑名规则是 Finder 式的「未命名.md → 未命名 2.md → …」。
// 通过注入 listDirFn 隔离 IPC，纯逻辑验证。
import { describe, expect, it } from "vitest";

import { freeUntitledName } from "./newFile";

function lister(names: string[]) {
  return async () => ({ entries: names.map((name) => ({ name })) });
}

describe("freeUntitledName", () => {
  it("空目录直接用 未命名.md", async () => {
    expect(await freeUntitledName("/tmp/x", lister([]))).toBe("未命名.md");
  });

  it("目录读不了（抛错）也兜底回基础名", async () => {
    const broken = async () => {
      throw new Error("boom");
    };
    expect(await freeUntitledName("/tmp/x", broken)).toBe("未命名.md");
  });

  it("被占用就顺延到 未命名 2.md / 未命名 3.md", async () => {
    expect(
      await freeUntitledName("/tmp/x", lister(["未命名.md", "别的.md"])),
    ).toBe("未命名 2.md");
    expect(
      await freeUntitledName(
        "/tmp/x",
        lister(["未命名.md", "未命名 2.md", "未命名 4.md"]),
      ),
    ).toBe("未命名 3.md");
  });

  it("中间的空档也要被填上（从 2 开始顺延找第一个空位）", async () => {
    expect(
      await freeUntitledName("/tmp/x", lister(["未命名.md", "未命名 2.md"])),
    ).toBe("未命名 3.md");
  });
});
