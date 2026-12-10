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
    let mut out: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let bytes = content.as_bytes();
    let mut i = 0usize;

    // 当前是否在代码块内，以及代码块的围栏标记（``` 或 ~~~）
    let mut fence: Option<&[u8]> = None;

    while i < bytes.len() {
        // 行首判断围栏
        let at_line_start = i == 0 || bytes[i - 1] == b'\n';
        if at_line_start {
            let rest = &content[i..];
            let trimmed = rest.trim_start_matches(' ');
            for marker in ["```", "~~~"] {
                if trimmed.starts_with(marker) {
                    let m = marker.as_bytes();
                    match fence {
                        Some(open) if open == m => fence = None,
                        None => fence = Some(m),
                        _ => {}
                    }
                    // 跳过整行
                    i += rest.find('\n').map(|p| p + 1).unwrap_or(rest.len());
                    continue;
                }
            }
        }

        // 代码块内一律不解析
        if fence.is_some() {
            i += 1;
            continue;
        }

        // 行内代码：跳过到下一个反引号
        if bytes[i] == b'`' {
            let mut j = i + 1;
            while j < bytes.len() && bytes[j] != b'`' {
                if bytes[j] == b'\n' {
                    break;
                }
                j += 1;
            }
            i = if j < bytes.len() && bytes[j] == b'`' { j + 1 } else { i + 1 };
            continue;
        }

        // 双链开始
        if i + 1 < bytes.len() && bytes[i] == b'[' && bytes[i + 1] == b'[' {
            let start = i + 2;
            if let Some(rel_end) = content[start..].find("]]") {
                let inner = &content[start..start + rel_end];
                // 目标 | 别名
                let target = inner.split('|').next().unwrap_or("").trim();
                // 去掉 #小节 部分
                let target = target.split('#').next().unwrap_or("").trim();
                if !target.is_empty() && !target.contains(['[', ']', '\n']) {
                    if seen.insert(target.to_string()) {
                        out.push(target.to_string());
                    }
                }
                i = start + rel_end + 2;
                continue;
            }
        }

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
