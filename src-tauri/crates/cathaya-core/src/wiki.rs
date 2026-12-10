//! 双链（`[[目标]]`）的提取与全库索引。
//!
//! 设计上的三条：
//!
//! 1. **不建 vault。** 索引范围就是侧边栏里已导入的那些文件夹，
//!    和搜索用的是同一套遍历规则（同样的忽略目录、同样的深度上限）。
//! 2. **不改用户的文件。** 双链只是 Markdown 里的一段文本，Cathaya
//!    负责把它渲染成可点的东西，绝不写回任何额外的元数据（没有 .obsidian/、
//!    没有 frontmatter 注入）。用别的编辑器打开，文件还是原样。
//! 3. **解析要避开代码。** 代码块和行内代码里的 `[[...]]` 不是链接——
//!    那是别人在写文档讲双链语法。这个坑 Obsidian 自己也踩过。

use std::collections::HashSet;
use std::path::PathBuf;

use serde::Serialize;

/// 一个文件的双链信息
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FileLink {
    pub path: String,
    /// 文件名去掉扩展名——双链写的就是这个名字
    pub name: String,
    /// 这个文件里引用到的目标名（已去重、保持出现顺序）
    pub links: Vec<String>,
}

/// 从 Markdown 文本里提取 `[[目标]]` / `[[目标|别名]]`。
///
/// 跳过：围栏代码块（``` 或 ~~~）、行内代码（`...`）。
/// 目标里的 `#标题` 部分会被去掉（`[[笔记#小节]]` → `笔记`）。
pub fn extract_wiki_links(content: &str) -> Vec<String> {
    // 全程按 **char** 索引，不用字节索引。
    //
    // 上一版用 `content.as_bytes()` 遍历，被一个 1554 字节的文件打穿了：
    // i 走到末尾时 `bytes[i]` 越界 panic，而这个 panic 在 tokio worker 上、
    // 没人接，直接把整个 app 带崩（2026-12-10 作者实测「打开就意外退出」）。
    // 另外字节索引在多字节 UTF-8 里还会踩「not a char boundary」。
    // 换 char 之后这两类问题在类型层面就不存在了。
    let mut out: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let chars: Vec<char> = content.chars().collect();
    let n = chars.len();
    let mut i = 0usize;
    let mut fence: Option<char> = None;
    let mut at_line_start = true;

    while i < n {
        let c = chars[i];

        // 行首：看是不是代码块围栏（``` 或 ~~~）
        if at_line_start {
            let mut k = i;
            while k < n && (chars[k] == ' ' || chars[k] == '\t') {
                k += 1;
            }
            let mut marker: Option<char> = None;
            if k + 2 < n {
                if chars[k] == '`' && chars[k + 1] == '`' && chars[k + 2] == '`' {
                    marker = Some('`');
                } else if chars[k] == '~' && chars[k + 1] == '~' && chars[k + 2] == '~' {
                    marker = Some('~');
                }
            }
            if let Some(m) = marker {
                match fence {
                    Some(open) if open == m => fence = None,
                    None => fence = Some(m),
                    _ => {}
                }
                // 整行跳过
                while i < n && chars[i] != '\n' {
                    i += 1;
                }
                if i < n {
                    i += 1;
                }
                at_line_start = true;
                continue;
            }
        }

        // 代码块内不解析
        if fence.is_some() {
            at_line_start = c == '\n';
            i += 1;
            continue;
        }

        // 行内代码：跳到配对的 `
        if c == '`' {
            let mut j = i + 1;
            while j < n && chars[j] != '`' && chars[j] != '\n' {
                j += 1;
            }
            i = if j < n && chars[j] == '`' { j + 1 } else { i + 1 };
            at_line_start = false;
            continue;
        }

        // 双链
        if c == '[' && i + 1 < n && chars[i + 1] == '[' {
            let mut j = i + 2;
            let mut close: Option<usize> = None;
            while j + 1 < n {
                if chars[j] == ']' && chars[j + 1] == ']' {
                    close = Some(j);
                    break;
                }
                if chars[j] == '\n' {
                    break; // 双链不跨行
                }
                j += 1;
            }
            if let Some(k) = close {
                let inner: String = chars[i + 2..k].iter().collect();
                let target = inner.split('|').next().unwrap_or("").trim();
                let target = target.split('#').next().unwrap_or("").trim();
                if !target.is_empty() && !target.contains(['[', ']', '\n']) {
                    if seen.insert(target.to_string()) {
                        out.push(target.to_string());
                    }
                }
                i = k + 2;
                at_line_start = false;
                continue;
            }
        }

        at_line_start = c == '\n';
        i += 1;
    }

    out
}

/// 扫描一组文件夹，返回每个 .md 的出链。
///
/// 遍历规则和搜索一致：跳过点开头的名字、跳过忽略目录、限制深度。
pub fn scan_wiki(folders: &[PathBuf]) -> Vec<FileLink> {
    let mut out: Vec<FileLink> = Vec::new();
    let mut visited_dirs: HashSet<PathBuf> = HashSet::new();
    let mut seen_files: HashSet<PathBuf> = HashSet::new();

    for folder in folders {
        let mut stack: Vec<(PathBuf, usize)> = vec![(folder.clone(), 0)];
        while let Some((dir, depth)) = stack.pop() {
            if depth >= MAX_DEPTH {
                continue;
            }
            let real_dir = std::fs::canonicalize(&dir).unwrap_or_else(|_| dir.clone());
            if !visited_dirs.insert(real_dir) {
                continue;
            }
            let Ok(rd) = std::fs::read_dir(&dir) else {
                continue;
            };
            for entry in rd.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with('.') || IGNORED_DIRS.contains(&name.as_str()) {
                    continue;
                }
                let path = entry.path();
                let Ok(ft) = entry.file_type() else { continue };
                if ft.is_dir() {
                    stack.push((path, depth + 1));
                    continue;
                }
                if !path
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("md"))
                {
                    continue;
                }
                let real = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
                if !seen_files.insert(real) {
                    continue;
                }
                let Ok(content) = std::fs::read_to_string(&path) else {
                    continue;
                };
                let name = path
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_default();
                out.push(FileLink {
                    path: path.to_string_lossy().to_string(),
                    name,
                    links: extract_wiki_links(&content),
                });
            }
        }
    }

    out
}

const MAX_DEPTH: usize = 16;
const IGNORED_DIRS: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    ".git",
    "vendor",
    "Pods",
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_link() {
        assert_eq!(extract_wiki_links("看 [[笔记A]]"), vec!["笔记A"]);
    }

    #[test]
    fn alias_and_heading() {
        assert_eq!(
            extract_wiki_links("[[笔记A|显示成别的]] 和 [[笔记B#小节]]"),
            vec!["笔记A", "笔记B"]
        );
    }

    #[test]
    fn dedup_keeps_order() {
        assert_eq!(
            extract_wiki_links("[[b]] 然后 [[a]] 再来 [[b]]"),
            vec!["b", "a"]
        );
    }

    #[test]
    fn skips_fenced_code() {
        let md = "正文 [[真链接]]\n\n```md\n[[假的]]\n```\n\n尾巴 [[也真]]";
        assert_eq!(extract_wiki_links(md), vec!["真链接", "也真"]);
    }

    #[test]
    fn skips_inline_code() {
        assert_eq!(
            extract_wiki_links("语法是 `[[目标]]` 这样，例如 [[真的]]"),
            vec!["真的"]
        );
    }

    #[test]
    fn ignores_empty_and_malformed() {
        assert!(extract_wiki_links("[[]] [[   ]] [[未闭合").is_empty());
    }

    #[test]
    fn survives_multibyte_and_edges() {
        // 上一版在这里 panic 过：字节索引走到末尾越界
        let cases = [
            "",
            "中",
            "结尾是围栏\n```",
            "结尾是反引号`",
            "未闭合 [[链接",
            "[[a]]   ",
            "```\n[[code]]\n```",
            "中文 [[目标]] 中文",
            "[[中文目标|中文别名]]",
            "emoji 👨‍👩‍👧‍👦 [[目标]]",
            &"很长".repeat(800),
        ];
        for c in cases {
            let _ = extract_wiki_links(c); // 只要不 panic 就算过
        }
        assert_eq!(extract_wiki_links("中文 [[目标]] 中文"), vec!["目标"]);
        assert_eq!(extract_wiki_links("结尾是围栏\n```"), Vec::<String>::new());
    }

    #[test]
    fn scan_reads_files() {
        let dir = std::env::temp_dir().join(format!("cathaya-wiki-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.md"), "链到 [[b]]").unwrap();
        std::fs::write(dir.join("b.md"), "没有链").unwrap();
        std::fs::write(dir.join("skip.txt"), "[[不是md]]").unwrap();

        let mut got = scan_wiki(&[dir.clone()]);
        got.sort_by(|x, y| x.name.cmp(&y.name));
        assert_eq!(got.len(), 2, "只该扫 .md");
        assert_eq!(got[0].name, "a");
        assert_eq!(got[0].links, vec!["b"]);
        assert_eq!(got[1].links.len(), 0);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
