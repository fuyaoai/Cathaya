//! scope.rs —— 「该搜哪些地方」
//!
//! CLI 不像 app 那样有个界面让用户选文件夹，它得自己去 app 的状态目录里读出
//! 「用户已经导入了哪些文件夹」。这样 AI 搜索的范围和用户在侧边栏看到的范围
//! 天然一致，不需要用户额外配置一遍。
//!
//! 范围由三部分构成：
//!   1. `folders.json` —— 用户导入的文件夹（递归搜）
//!   2. `recent.json`  —— 最近打开过的文件里，**不在任何已导入文件夹内**的那些
//!   3. `--dir`        —— 命令行显式指定，完全取代上面两者

use std::collections::HashSet;
use std::path::{Path, PathBuf};

/// app 的 bundle identifier（来自 `tauri.conf.json`）。
/// 状态目录路径 = `~/Library/Application Support/<这个字符串>`。
const APP_IDENTIFIER: &str = "app.cathaya.editor";

/// 一次搜索的范围。
#[derive(Debug, Default, Clone)]
pub struct Scope {
    /// 要递归遍历的文件夹
    pub folders: Vec<PathBuf>,
    /// 不属于任何 `folders` 的单个文件（来自「最近打开」）
    ///
    /// 为什么要单列出来：用户可能双击打开了一个孤立的 .md（不在任何已导入文件夹里），
    /// 这篇笔记他自己是当成知识库的一部分的，AI 也该能搜到。
    pub loose_files: Vec<PathBuf>,
}

impl Scope {
    pub fn is_empty(&self) -> bool {
        self.folders.is_empty() && self.loose_files.is_empty()
    }
}

/// app 状态目录。
///
/// 为什么不复用 `cathaya_lib::state_dir()`：那个函数签名要 `&AppHandle`，
/// 是 Tauri 的东西，CLI 里根本没有 AppHandle。所以这里自己拼路径。
///
/// `CATHAYA_STATE_DIR` 环境变量可以覆盖，测试靠它把状态指到临时目录。
pub fn default_state_dir() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("CATHAYA_STATE_DIR") {
        if !p.is_empty() {
            return Some(PathBuf::from(p));
        }
    }
    let home = std::env::var_os("HOME")?;
    Some(
        PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join(APP_IDENTIFIER),
    )
}

/// 解析出这次要搜的范围。
///
/// `overrides` 非空（用户传了 `--dir`）时**完全取代**状态目录里的配置，
/// 并且 `loose_files` 一并清空——显式指定目录的语义就是「只搜这里」，
/// 如果还偷偷带上最近打开的文件，`--dir` 就不是一个可信的限定手段了
/// （测试和脚本都依赖这个可预测性）。
pub fn resolve_scope(state_dir: &Path, overrides: &[PathBuf]) -> Scope {
    if !overrides.is_empty() {
        return Scope {
            folders: dedup_existing_dirs(overrides.iter().cloned()),
            loose_files: vec![],
        };
    }

    let folders = dedup_existing_dirs(read_folders(state_dir).into_iter());

    // 已导入文件夹的真实路径，用来判断某个 recent 文件是不是已经被覆盖了
    let folder_reals: Vec<PathBuf> = folders
        .iter()
        .map(|f| std::fs::canonicalize(f).unwrap_or_else(|_| f.clone()))
        .collect();

    let mut seen: HashSet<PathBuf> = HashSet::new();
    let mut loose_files = Vec::new();
    for p in read_recent_paths(state_dir) {
        // 失效条目静默跳过。实测老大的 recent.json 45 条里有 4 条文件已被删除——
        // 这属于正常状态（app 也是这么处理的），不该让 CLI 报错或输出噪音。
        if !p.is_file() {
            continue;
        }
        let real = std::fs::canonicalize(&p).unwrap_or_else(|_| p.clone());
        // 已经在某个已导入文件夹里 → 会被目录遍历搜到，别再单独搜一遍
        if folder_reals.iter().any(|f| real.starts_with(f)) {
            continue;
        }
        if seen.insert(real.clone()) {
            loose_files.push(real);
        }
    }

    Scope {
        folders,
        loose_files,
    }
}

/// 读 `folders.json`（纯 JSON 字符串数组）。读不到就当空。
fn read_folders(state_dir: &Path) -> Vec<PathBuf> {
    let Ok(raw) = std::fs::read_to_string(state_dir.join("folders.json")) else {
        return vec![];
    };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return vec![];
    };
    v.as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str())
                .map(PathBuf::from)
                .collect()
        })
        .unwrap_or_default()
}

/// 读 `recent.json`（`[{name, openedAt, path}]`）里的 path，保持原有顺序
/// （app 里是按最近打开时间倒序存的，越前面越新）。
///
/// 这个顺序有用：`search.rs` 会给「在最近打开列表里」的文件加分。
pub fn read_recent_paths(state_dir: &Path) -> Vec<PathBuf> {
    let Ok(raw) = std::fs::read_to_string(state_dir.join("recent.json")) else {
        return vec![];
    };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return vec![];
    };
    v.as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.get("path").and_then(|p| p.as_str()))
                .map(PathBuf::from)
                .collect()
        })
        .unwrap_or_default()
}

/// 去掉不存在的、重复的、以及被别的条目包含的目录。
///
/// 「被包含」也要去掉：如果同时导入了 `/a` 和 `/a/b`，遍历 `/a` 时已经会进
/// `/a/b`，不去掉就会把 `/a/b` 里的文件搜两遍（`search.rs` 的 visited 去重
/// 能拦住重复结果，但白跑一趟）。
fn dedup_existing_dirs(iter: impl Iterator<Item = PathBuf>) -> Vec<PathBuf> {
    let mut reals: Vec<PathBuf> = Vec::new();
    for p in iter {
        if !p.is_dir() {
            continue;
        }
        let real = std::fs::canonicalize(&p).unwrap_or(p);
        if reals.iter().any(|r| real == *r || real.starts_with(r)) {
            continue;
        }
        // 反向包含：新来的是祖先，把已有的后代替换掉
        reals.retain(|r| !r.starts_with(&real));
        reals.push(real);
    }
    reals.sort();
    reals
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Fixture(PathBuf);

    impl Fixture {
        fn new(tag: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "cathaya-scope-{}-{}",
                tag,
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir_all(p.join("state")).unwrap();
            Fixture(p)
        }
        fn state(&self) -> PathBuf {
            self.0.join("state")
        }
        fn dir(&self, name: &str) -> PathBuf {
            let p = self.0.join(name);
            fs::create_dir_all(&p).unwrap();
            p
        }
        fn file(&self, rel: &str, body: &str) -> PathBuf {
            let p = self.0.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(&p, body).unwrap();
            p
        }
        fn write_folders(&self, dirs: &[&PathBuf]) {
            let arr: Vec<String> = dirs.iter().map(|d| d.to_string_lossy().into()).collect();
            fs::write(
                self.state().join("folders.json"),
                serde_json::to_string(&arr).unwrap(),
            )
            .unwrap();
        }
        fn write_recent(&self, paths: &[PathBuf]) {
            let arr: Vec<serde_json::Value> = paths
                .iter()
                .map(|p| {
                    serde_json::json!({
                        "name": p.file_name().unwrap().to_string_lossy(),
                        "openedAt": 1_700_000_000_000i64,
                        "path": p.to_string_lossy(),
                    })
                })
                .collect();
            fs::write(
                self.state().join("recent.json"),
                serde_json::to_string(&arr).unwrap(),
            )
            .unwrap();
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn missing_state_files_yield_empty_scope() {
        let f = Fixture::new("empty");
        let s = resolve_scope(&f.state(), &[]);
        assert!(s.is_empty(), "状态文件都读不到时应该是空范围，由 CLI 去报错");
    }

    #[test]
    fn reads_imported_folders() {
        let f = Fixture::new("folders");
        let a = f.dir("库A");
        f.write_folders(&[&a]);
        let s = resolve_scope(&f.state(), &[]);
        assert_eq!(s.folders.len(), 1);
        assert!(s.folders[0].ends_with("库A"));
    }

    /// 已导入文件夹里的文件不该再进 loose_files——否则同一篇会被搜两遍。
    #[test]
    fn recent_file_inside_folder_is_not_duplicated() {
        let f = Fixture::new("dedup");
        let a = f.dir("库A");
        let inside = f.file("库A/笔记.md", "内容");
        f.write_folders(&[&a]);
        f.write_recent(&[inside]);
        let s = resolve_scope(&f.state(), &[]);
        assert_eq!(s.folders.len(), 1);
        assert!(
            s.loose_files.is_empty(),
            "已在导入文件夹内的最近文件不该重复进 loose_files，实际: {:?}",
            s.loose_files
        );
    }

    /// 不在任何已导入文件夹里的最近文件**必须**被纳入——这是老大明确要求的，
    /// 也顺带补掉 PRD 附录 C 记的「⌘P 候选集缺孤立最近文件」。
    #[test]
    fn orphan_recent_file_is_included() {
        let f = Fixture::new("orphan");
        let a = f.dir("库A");
        let outside = f.file("别处/孤立.md", "内容");
        f.write_folders(&[&a]);
        f.write_recent(&[outside]);
        let s = resolve_scope(&f.state(), &[]);
        assert_eq!(s.loose_files.len(), 1);
        assert!(s.loose_files[0].ends_with("孤立.md"));
    }

    /// recent.json 里的失效条目（文件已删）静默跳过，不报错也不留空壳。
    /// 实测老大真实数据 45 条里有 4 条是这样的。
    #[test]
    fn dead_recent_entries_are_skipped() {
        let f = Fixture::new("dead");
        let alive = f.file("别处/活着.md", "内容");
        let dead = f.0.join("别处/已删除.md");
        f.write_recent(&[dead, alive]);
        let s = resolve_scope(&f.state(), &[]);
        assert_eq!(s.loose_files.len(), 1);
        assert!(s.loose_files[0].ends_with("活着.md"));
    }

    /// `--dir` 完全取代状态配置，且不偷偷带上最近打开的文件。
    #[test]
    fn overrides_replace_everything() {
        let f = Fixture::new("override");
        let a = f.dir("库A");
        let b = f.dir("库B");
        let outside = f.file("别处/孤立.md", "内容");
        f.write_folders(&[&a]);
        f.write_recent(&[outside]);

        let s = resolve_scope(&f.state(), &[b.clone()]);
        assert_eq!(s.folders.len(), 1);
        assert!(s.folders[0].ends_with("库B"), "--dir 应该取代 folders.json");
        assert!(
            s.loose_files.is_empty(),
            "--dir 的语义是「只搜这里」，不能再带上最近打开的文件"
        );
    }

    /// 同时导入父目录和子目录时，只留父目录（子目录会被遍历到）。
    #[test]
    fn nested_folders_collapse_to_ancestor() {
        let f = Fixture::new("nested");
        let parent = f.dir("库A");
        let child = f.dir("库A/子");
        // 两种顺序都要正确：先父后子、先子后父
        f.write_folders(&[&parent, &child]);
        assert_eq!(resolve_scope(&f.state(), &[]).folders.len(), 1);
        f.write_folders(&[&child, &parent]);
        let s = resolve_scope(&f.state(), &[]);
        assert_eq!(s.folders.len(), 1, "实际: {:?}", s.folders);
        assert!(s.folders[0].ends_with("库A"));
    }

    /// 不存在的目录被丢掉（用户导入后又把文件夹删了/移动了）。
    #[test]
    fn nonexistent_folders_are_dropped() {
        let f = Fixture::new("gone");
        let a = f.dir("库A");
        let gone = f.0.join("已经没了");
        f.write_folders(&[&a, &gone]);
        assert_eq!(resolve_scope(&f.state(), &[]).folders.len(), 1);
    }

    /// 状态文件坏了（不是合法 JSON）不能 panic，退化成空。
    #[test]
    fn corrupt_state_files_do_not_panic() {
        let f = Fixture::new("corrupt");
        fs::write(f.state().join("folders.json"), "{ 这不是 JSON").unwrap();
        fs::write(f.state().join("recent.json"), "[[[").unwrap();
        assert!(resolve_scope(&f.state(), &[]).is_empty());
    }
}
