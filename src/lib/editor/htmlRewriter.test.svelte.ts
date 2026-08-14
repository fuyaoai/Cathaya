// htmlRewriter 单测：相对路径图片重写为 asset:// 协议

import { describe, expect, it } from "vitest";
import { resolveRelativePath, rewriteHtmlAssets } from "./htmlRewriter";

describe("resolveRelativePath", () => {
  it("拼接相对路径", () => {
    expect(resolveRelativePath("/a/b/", "c.png")).toBe("/a/b/c.png");
    expect(resolveRelativePath("/a/b/", "sub/d.png")).toBe("/a/b/sub/d.png");
  });

  it("处理 ./ 和 ../", () => {
    expect(resolveRelativePath("/a/b/", "./c.png")).toBe("/a/b/c.png");
    expect(resolveRelativePath("/a/b/", "../c.png")).toBe("/a/c.png");
    expect(resolveRelativePath("/a/b/c/", "../../d.png")).toBe("/a/d.png");
  });

  it("../ 越界时停在根", () => {
    expect(resolveRelativePath("/a/", "../../x.png")).toBe("/x.png");
  });
});

describe("rewriteHtmlAssets", () => {
  const toUrl = (p: string) => `asset://mock${p}`;

  it("相对路径图片重写为 asset://（带相对目录）", () => {
    const html = '<img src="images/a.png" alt="x">';
    const out = rewriteHtmlAssets(html, "/proj/report.html", toUrl);
    expect(out).toBe('<img src="asset://mock/proj/images/a.png" alt="x">');
  });

  it("支持 ../ 相对路径", () => {
    const out = rewriteHtmlAssets(
      '<img src="../img/b.png">',
      "/proj/sub/report.html",
      toUrl,
    );
    expect(out).toBe('<img src="asset://mock/proj/img/b.png">');
  });

  it("外链 / data: / 绝对路径不动", () => {
    const html = [
      '<img src="https://example.com/a.png">',
      '<img src="data:image/png;base64,xxx">',
      '<img src="/abs/b.png">',
    ].join("");
    expect(rewriteHtmlAssets(html, "/proj/report.html", toUrl)).toBe(html);
  });

  it("没有目录的路径退回根（防御）", () => {
    const out = rewriteHtmlAssets('<img src="a.png">', "report.html", toUrl);
    expect(out).toBe('<img src="asset://mock/a.png">');
  });
});
