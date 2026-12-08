//! frontmatter.rs —— 只回答一个问题：这篇笔记有没有被标成私密？
//!
//! 为什么不上 YAML 解析库：我们**只**需要判断 `private` 这一个键。`serde_yaml`
//! 已经停止维护，为了一个布尔判断引入一个无人维护的 YAML 实现不划算。真要解析
//! 完整 frontmatter（比如以后做 tags 检索）再单独评估。
//!
//! 这个模块是 `cathaya` CLI 隐私硬闸的地基（PRD §13.5）：标了 `private: true`
//! 的笔记，内容绝不能被任何外部 AI 看到。

use std::fs::File;
use std::io::Read;
use std::path::Path;

/// 判定私密只读文件头部这么多字节。
///
/// frontmatter 按约定在文件最开头，4 KB 足够装下任何正常的 frontmatter 块。
/// 上限的意义是「别为了一个布尔判断把几百个文件整份读进内存」——CLI 搜索
/// 会对每个命中文件调一次这个函数。
const FRONTMATTER_PEEK_BYTES: usize = 4096;

/// 这篇笔记是否被标记为私密（frontmatter 里 `private: true`）。
///
/// **⚠️ 这个判定必须每次现读文件本身，绝不允许缓存、绝不允许查索引。**
/// 理由（reflect-open 踩过的坑）：用户刚给一篇笔记加上 `private: true`，
/// 如果隐私判定读的是缓存或索引里的旧值，就存在一个「已经标了但还在外泄」
/// 的窗口期。隐私闸门不能有窗口期。读一次文件头 4 KB 的代价，换的是这个保证。
///
/// **读不出来时返回 `true`（当作私密）** —— 安全侧倒。判断不了的时候，
/// 宁可少给 AI 一篇，也不要冒险多给一篇。
///
/// 判定规则（刻意保守）：
/// - 文件必须以 `---` 开头（第一行只有 `---`），否则视为没有 frontmatter
/// - 在第一个闭合的 `---` 之前找**顶层**的 `private:` 键
/// - 值为 `true` / `yes` / `on`（大小写不敏感）算私密
/// - 缩进的 `private:` 不算——那是嵌套在别的结构里的，不是顶层的隐私标记
pub fn is_private(path: &Path) -> bool {
    let Ok(mut f) = File::open(path) else {
        // 打不开（权限/刚被删）→ 判断不了 → 当作私密
        return true;
    };
    let mut buf = vec![0u8; FRONTMATTER_PEEK_BYTES];
    let n = match f.read(&mut buf) {
        Ok(n) => n,
        Err(_) => return true,
    };
    buf.truncate(n);
    // 不是 UTF-8 就不是我们能处理的 Markdown。二进制文件本来也不该走到这里
    // （搜索只看 md/txt 扩展名），保守当作私密。
    let Ok(head) = String::from_utf8(buf) else {
        return true;
    };
    has_private_flag(&head)
}

/// 纯字符串版本，方便测试和「内容已经在手里」的调用方复用。
///
/// 注意传进来的可能是被 4 KB 截断的头部，所以「找不到闭合的 `---`」要当成
/// 「frontmatter 没结束」继续在已有内容里找，而不是直接判定无 frontmatter。
pub fn has_private_flag(head: &str) -> bool {
    // 允许 UTF-8 BOM 和 CRLF
    let head = head.strip_prefix('\u{feff}').unwrap_or(head);
    let mut lines = head.lines();

    // 第一行必须正好是 ---（trim_end 兼容 CRLF；不 trim_start：缩进的 --- 不算）
    match lines.next() {
        Some(first) if first.trim_end() == "---" => {}
        _ => return false,
    }

    for line in lines {
        let line = line.trim_end();
        // frontmatter 结束。正文里的 `---`（分隔线）在这之后，不参与判定。
        if line == "---" || line == "..." {
            return false;
        }
        // 缩进的键属于嵌套结构，不是顶层隐私标记
        if line.starts_with(' ') || line.starts_with('\t') || line.starts_with('-') {
            continue;
        }
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        if !key.trim().eq_ignore_ascii_case("private") {
            continue;
        }
        // 去掉行内注释和引号：private: true # 别给 AI 看
        let value = value.split('#').next().unwrap_or("").trim();
        let value = value.trim_matches(|c| c == '"' || c == '\'').trim();
        return matches!(
            value.to_ascii_lowercase().as_str(),
            "true" | "yes" | "on"
        );
    }
    // 走到这里说明 frontmatter 没闭合（被 4 KB 截断，或者用户写坏了）。
    // 里面没出现 private 就放行——不能因为「没闭合」这一条就把大量正常笔记
    // （比如开头就是一条分隔线的）从 AI 视野里误删。
    // 反过来，没闭合但**出现了** private: true 的情况在上面的循环里已经返回 true 了，
    // 那才是该倒向安全一侧的情形（见 unclosed_frontmatter_with_private_flag_is_private）。
    false
}

/// 顺手取 frontmatter 之后的正文里第一个 H1 标题（`# 标题`）。
///
/// 放在这个模块是因为它和 frontmatter 共用「先跳过头部」这套逻辑。
/// 搜索排序和 `show` / `list` 的 `title` 字段都要用它。
///
/// 只认 ATX 风格的 `# 标题`，不认 setext（下面画 `===` 那种）——后者在
/// 实际的 .md 里罕见，而且和 frontmatter 的 `---` 容易混。
pub fn extract_h1(content: &str) -> Option<String> {
    let content = content.strip_prefix('\u{feff}').unwrap_or(content);
    let mut lines = content.lines().peekable();

    // 有 frontmatter 就先跳过整块
    if lines.peek().map(|l| l.trim_end() == "---").unwrap_or(false) {
        lines.next();
        let mut closed = false;
        for line in lines.by_ref() {
            let t = line.trim_end();
            if t == "---" || t == "..." {
                closed = true;
                break;
            }
        }
        // frontmatter 没闭合 → 整个文件都在头里，没有正文标题可取
        if !closed {
            return None;
        }
    }

    let mut in_fence = false;
    for line in lines {
        let t = line.trim();
        // 代码块里的 `# 注释` 不是标题
        if t.starts_with("```") || t.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        if let Some(rest) = t.strip_prefix("# ") {
            let title = rest.trim();
            if !title.is_empty() {
                return Some(title.to_string());
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_frontmatter_is_not_private() {
        assert!(!has_private_flag("# 标题\n\n正文\n"));
        assert!(!has_private_flag(""));
        // 只有 `private: true` 但没有 frontmatter 块 → 不算
        assert!(!has_private_flag("private: true\n"));
    }

    #[test]
    fn detects_private_true() {
        assert!(has_private_flag("---\nprivate: true\n---\n正文\n"));
        assert!(has_private_flag("---\ntitle: 甲\nprivate: yes\n---\n"));
        assert!(has_private_flag("---\nPrivate: TRUE\n---\n"));
        assert!(has_private_flag("---\nprivate: on\n---\n"));
        assert!(has_private_flag("---\nprivate: \"true\"\n---\n"));
        assert!(has_private_flag("---\nprivate: true # 别给 AI 看\n---\n"));
    }

    #[test]
    fn private_false_is_not_private() {
        assert!(!has_private_flag("---\nprivate: false\n---\n"));
        assert!(!has_private_flag("---\nprivate: no\n---\n"));
        assert!(!has_private_flag("---\nprivate:\n---\n"));
    }

    /// CRLF 换行不能让判定失效。Windows 上编辑过的文件、从网页粘的内容都可能是 CRLF。
    #[test]
    fn crlf_still_detected() {
        assert!(has_private_flag("---\r\nprivate: true\r\n---\r\n正文\r\n"));
        assert!(!has_private_flag("---\r\nprivate: false\r\n---\r\n"));
    }

    /// 正文里的 `---`（水平分隔线）后面出现 private 不能误判。
    /// 这是最容易写错的一条：如果实现只是「全文找 private:」就会中招。
    #[test]
    fn private_in_body_after_divider_is_ignored() {
        let md = "---\ntitle: 甲\n---\n\n# 标题\n\n---\n\nprivate: true 这是正文里在讨论隐私字段\n";
        assert!(!has_private_flag(md));
    }

    /// 第一行是 `---` 但通篇找不到闭合的 `---`，同时里面出现了顶层 `private: true`：
    /// **当作私密**。
    ///
    /// 为什么倒向私密：这种文件「究竟是没闭合的 frontmatter，还是正文一上来就画了
    /// 条分隔线」是真的分不清的。分不清的时候两种错法的代价完全不对称——判成私密
    /// 最坏是 AI 少看到一篇笔记，判成公开则可能把用户明确标了不给看的内容送出去。
    /// 所以这里刻意不去猜，直接倒向安全一侧。
    #[test]
    fn unclosed_frontmatter_with_private_flag_is_private() {
        assert!(has_private_flag("---\n\n# 标题\n\nprivate: true\n"));
    }

    /// 但没出现 private 标记的话，不该因为「frontmatter 没闭合」就把整篇藏起来——
    /// 那会把大量正常笔记（比如开头就是分隔线的）从 AI 视野里误删。
    #[test]
    fn unclosed_frontmatter_without_flag_is_not_private() {
        assert!(!has_private_flag("---\n\n# 标题\n\n正文一句话\n"));
    }

    /// 缩进的 private 属于嵌套结构，不是顶层隐私标记。
    #[test]
    fn indented_private_is_not_toplevel() {
        assert!(!has_private_flag("---\nmeta:\n  private: true\n---\n"));
        assert!(!has_private_flag("---\nlist:\n  - private: true\n---\n"));
    }

    /// 读不出来的文件 → 当作私密（安全侧倒）。
    /// 这条是刻意的：判断不了的时候宁可少给 AI 一篇。
    #[test]
    fn unreadable_file_is_treated_as_private() {
        assert!(is_private(Path::new("/根本不存在的路径/x.md")));
        // 目录也读不成文本
        assert!(is_private(Path::new("/tmp")));
    }

    #[test]
    fn is_private_reads_real_file() {
        let dir = std::env::temp_dir().join(format!(
            "cathaya-fm-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let secret = dir.join("秘密.md");
        let open = dir.join("公开.md");
        std::fs::write(&secret, "---\nprivate: true\n---\n内容\n").unwrap();
        std::fs::write(&open, "# 公开\n内容\n").unwrap();
        assert!(is_private(&secret));
        assert!(!is_private(&open));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn h1_extraction() {
        assert_eq!(extract_h1("# 定价策略\n正文"), Some("定价策略".into()));
        assert_eq!(
            extract_h1("---\ntitle: 甲\n---\n\n# 定价策略\n"),
            Some("定价策略".into())
        );
        // 二级标题不算 H1
        assert_eq!(extract_h1("## 小标题\n"), None);
        // 代码块里的 # 不算
        assert_eq!(extract_h1("```\n# 这是注释\n```\n# 真标题\n"), Some("真标题".into()));
        // `#标题`（没空格）在 CommonMark 里不是标题
        assert_eq!(extract_h1("#不是标题\n"), None);
        assert_eq!(extract_h1(""), None);
    }
}
