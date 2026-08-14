// Cathaya 导出 PDF 的排版模板。
//
// 设计：模板 = 打印 CSS + 可选的前置/后置骨架（由 md 的 front matter 驱动）。
// 用户用 md 写内容，导出时选模板，套上排版输出。
//
// 公文/申请书这类需要"红头/落款"的模板，约定在 md 文件头写：
//   ---
//   template: document
//   title: 关于 xxx 的通知
//   docNo: 国办发〔2026〕1号
//   author: 某某单位
//   date: 2026年8月14日
//   ---

export type DocMeta = {
  template?: string;
  title?: string;
  /** 发文字号（公文版头） */
  docNo?: string;
  /** 落款单位 / 申请人 */
  author?: string;
  date?: string;
};

/** 解析 md 开头的 front matter（--- 包裹的 yaml 子集，key: value） */
export function parseFrontMatter(md: string): { meta: DocMeta; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(md);
  if (!m) return { meta: {}, body: md };
  const meta: DocMeta = {};
  for (const line of m[1].split("\n")) {
    const kv = /^\s*([A-Za-z_][\w]*)\s*:\s*(.+?)\s*$/.exec(line);
    if (kv) meta[kv[1] as keyof DocMeta] = kv[2];
  }
  return { meta, body: md.slice(m[0].length) };
}

/** front matter 的值要转义（可能含 < > &） */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export type ExportTemplate = {
  id: string;
  name: string;
  desc: string;
  css: string;
  /** 生成正文前后的骨架（红头/落款等） */
  build?: (meta: DocMeta) => { header?: string; footer?: string };
};

export const templates: ExportTemplate[] = [
  {
    id: "simple",
    name: "简单排版",
    desc: "通用 Markdown 排版：衬线正文、层级标题、表格代码块样式",
    css: `
      @page { size: A4; margin: 2.5cm 2.2cm; }
      body { font-family: "Songti SC","STSong",serif; font-size: 12pt; line-height: 1.75; color: #1a1a1a; margin: 0; }
      h1 { font-size: 20pt; font-family:"Heiti SC","STHeiti",sans-serif; margin: 1em 0 0.5em; }
      h2 { font-size: 16pt; font-family:"Heiti SC","STHeiti",sans-serif; margin: 1em 0 0.5em; }
      h3 { font-size: 13pt; margin: 0.8em 0 0.4em; }
      p { margin: 0.5em 0; }
      code { font-family:"SF Mono",Menlo,monospace; background:#f2f2f2; padding:0.1em 0.3em; border-radius:3px; }
      pre { background:#f7f7f7; border:1px solid #ddd; padding:0.8em 1em; overflow-x:auto; }
      pre code { background:none; padding:0; }
      blockquote { border-left:3px solid #bbb; margin:0.8em 0; padding-left:1em; color:#555; }
      table { border-collapse:collapse; margin:1em 0; width:100%; }
      th,td { border:1px solid #999; padding:0.35em 0.6em; text-align:left; }
      th { background:#f0f0f0; }
      hr { border:none; border-top:1px solid #bbb; margin:1.5em 0; }
      img { max-width:100%; }
    `,
  },
  {
    id: "contract",
    name: "合同排版",
    desc: "标题居中大字、正文疏行距、条款分明，适合合同/协议",
    css: `
      @page { size: A4; margin: 2.6cm 2.4cm; }
      body { font-family: "Songti SC","STSong",serif; font-size: 12pt; line-height: 1.9; color:#111; margin:0; }
      h1 { text-align:center; font-family:"Heiti SC","STHeiti",sans-serif; font-size:18pt; font-weight:bold; letter-spacing:0.15em; margin:0.5em 0 1.5em; }
      h2 { font-family:"Heiti SC","STHeiti",sans-serif; font-size:13pt; margin:1.2em 0 0.6em; }
      h3 { font-size:12pt; margin:1em 0 0.5em; }
      p { text-align:justify; margin:0.4em 0; }
      ol { padding-left:2em; }
      ul { padding-left:1.6em; }
      table { border-collapse:collapse; width:100%; margin:1em 0; }
      th,td { border:1px solid #333; padding:0.4em 0.6em; }
      hr { border:none; border-top:1px solid #000; margin:2em 0; }
    `,
  },
  {
    id: "application",
    name: "申请书排版",
    desc: "仿宋正文首行缩进、标题居中，落款右对齐（front matter 填 author/date）",
    css: `
      @page { size: A4; margin: 2.8cm 2.6cm; }
      body { font-family:"FangSong","STFangsong",serif; font-size:14pt; line-height:1.8; color:#111; margin:0; }
      h1 { text-align:center; font-family:"Heiti SC","STHeiti",sans-serif; font-size:18pt; margin:0.5em 0 1.5em; }
      p { text-indent:2em; text-align:justify; margin:0.4em 0; }
      .doc-sign { text-align:right; margin-top:3em; line-height:1.9; }
    `,
    build: (meta) => ({
      footer:
        meta.author || meta.date
          ? `<div class="doc-sign">
              ${meta.author ? `<p>${escapeHtml(meta.author)}</p>` : ""}
              ${meta.date ? `<p>${escapeHtml(meta.date)}</p>` : ""}
            </div>`
          : "",
    }),
  },
  {
    id: "document",
    name: "公文排版",
    desc: "红头 + 红线 + 小标宋标题 + 仿宋正文（front matter 填 title/docNo/author/date）",
    css: `
      @page { size: A4; margin: 3.7cm 2.8cm 3.5cm; }
      body { font-family:"FangSong","STFangsong",serif; font-size:16pt; line-height:1.75; color:#000; margin:0; }
      .doc-no { text-align:center; color:#e60000; font-size:16pt; letter-spacing:0.05em; }
      .red-line { border-top:2.5px solid #e60000; margin:0.8em 0 2.2em; }
      .doc-title { font-family:"STZhongsong","Songti SC",serif; font-size:22pt; font-weight:bold; text-align:center; line-height:1.4; margin:0 0 1.5em; }
      .doc-body p { text-indent:2em; margin:0 0 0.5em; text-align:justify; }
      .doc-body h1 { font-family:"Heiti SC","STHeiti",sans-serif; font-size:16pt; margin:1em 0 0.5em; }
      .doc-body h2 { font-family:"Kaiti SC","STKaiti",serif; font-size:16pt; margin:0.8em 0 0.4em; }
      .doc-body h3 { font-weight:bold; font-size:16pt; margin:0.8em 0 0.4em; }
      .doc-sign { text-align:right; margin-top:3.5em; line-height:1.9; }
      .doc-sign p { margin:0.2em 0; }
    `,
    build: (meta) => ({
      header: `
        <div class="doc-no">${escapeHtml(meta.docNo ?? "")}</div>
        <div class="red-line"></div>
        ${meta.title ? `<h1 class="doc-title">${escapeHtml(meta.title)}</h1>` : ""}
      `,
      footer:
        meta.author || meta.date
          ? `<div class="doc-sign">
              ${meta.author ? `<p>${escapeHtml(meta.author)}</p>` : ""}
              ${meta.date ? `<p>${escapeHtml(meta.date)}</p>` : ""}
            </div>`
          : "",
    }),
  },
];
