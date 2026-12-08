//! `cathaya` CLI 的契约测试。
//!
//! # 这些测试钉的是什么
//!
//! 上层单元测试（cathaya-core）钉的是「逻辑对不对」。这里钉的是**对外契约**：
//! JSON 字段名、退出码、stdout/stderr 的分工。这三件事一旦变了，所有照着
//! 它们写的 AI 提示词和调用代码会**静默**坏掉——不会报错，只会给出错的答案。
//! 所以必须跑真二进制、断真字段名，而不是调库函数。
//!
//! # 为什么用 CATHAYA_STATE_DIR 而不是全靠 --dir
//!
//! `show` / `path` / `open` 三条命令**没有** `--dir` 参数（定位一篇笔记的范围
//! 就该是「我的知识库」，不该由调用方临时改）。所以夹具得从状态目录注入，
//! 顺带把 folders.json / recent.json 的解析也一起测了。
//!
//! ⚠️ 每个测试都必须设 `CATHAYA_STATE_DIR`。忘了设就会读到**真实的**
//! `~/Library/Application Support/`——测试会依赖开发者本机的笔记，
//! 在别人机器上和 CI 上表现不一样。

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

/// 夹具：一个笔记目录 + 一个假状态目录，析构时一起删。
struct Fx {
    root: PathBuf,
}

impl Fx {
    fn new(tag: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "cathaya-cli-{}-{}",
            tag,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(root.join("notes")).unwrap();
        fs::create_dir_all(root.join("state")).unwrap();
        Fx { root }
    }

    fn notes(&self) -> PathBuf {
        self.root.join("notes")
    }

    fn state(&self) -> PathBuf {
        self.root.join("state")
    }

    fn write(&self, rel: &str, body: &str) -> PathBuf {
        let p = self.notes().join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(&p, body).unwrap();
        p
    }

    /// 夹具文件的**规范化**路径，用来和 CLI 的输出对比。
    ///
    /// 为什么需要这一步：macOS 的 `/var` 是指向 `/private/var` 的软链，
    /// 而 `$TMPDIR` 在 `/var` 下面。CLI 输出的是 canonicalize 之后的真实路径
    /// （`resolve_scope` 会规范化已导入文件夹），所以直接拿 `write()` 的返回值
    /// 去比会差一个 `/private` 前缀。
    ///
    /// 规范化本身是**刻意的**：同一个文件经不同软链路径进来会被认成同一个，
    /// AI 不会拿到两条指向同一篇笔记的结果。
    fn real(&self, rel: &str) -> String {
        fs::canonicalize(self.notes().join(rel))
            .unwrap()
            .to_string_lossy()
            .to_string()
    }

    /// 把笔记目录写进 folders.json，模拟「用户在 Cathaya 里导入了这个文件夹」。
    fn import_notes_dir(&self) {
        let json = serde_json::to_string(&vec![self.notes().to_string_lossy()]).unwrap();
        fs::write(self.state().join("folders.json"), json).unwrap();
    }

    fn run(&self, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_cathaya-cli"))
            .args(args)
            .env("CATHAYA_STATE_DIR", self.state())
            // cwd 定在一个和夹具无关的地方：否则「相对路径」那一步会
            // 意外命中，测不出我们想测的那条匹配路径。
            .current_dir(std::env::temp_dir())
            .output()
            .expect("跑不起 cathaya-cli 二进制")
    }
}

impl Drop for Fx {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn code(o: &Output) -> i32 {
    o.status.code().expect("进程被信号杀了，没有退出码")
}

fn stdout(o: &Output) -> String {
    String::from_utf8_lossy(&o.stdout).to_string()
}

fn stderr(o: &Output) -> String {
    String::from_utf8_lossy(&o.stderr).to_string()
}

/// stdout 必须是**恰好一个**合法 JSON 文档。
/// 这个断言等价于手工验证里的 `cathaya search x > out.json && python3 -m json.tool`。
fn json_of(o: &Output) -> serde_json::Value {
    let s = stdout(o);
    serde_json::from_str(&s).unwrap_or_else(|e| {
        panic!(
            "stdout 不是合法 JSON（有提示文字漏进 stdout 了？）\n错误: {e}\nstdout:\n{s}\nstderr:\n{}",
            stderr(o)
        )
    })
}

fn dir_arg(p: &Path) -> String {
    p.to_string_lossy().to_string()
}

// ===== search 的字段契约 =====

/// `--json` 的字段名是锁死的契约（PRD §13.5）。这个测试逐个点名，
/// 改名/删字段会直接红。
#[test]
fn search_json_has_every_contract_field() {
    let f = Fx::new("search-fields");
    f.write("定价策略.md", "# 定价策略\n我们按席位定价。\n定价还要考虑折扣。\n");
    let d = dir_arg(&f.notes());

    let o = f.run(&["search", "定价", "--json", "--dir", &d]);
    assert_eq!(code(&o), 0, "stderr: {}", stderr(&o));
    let v = json_of(&o);

    // 顶层
    assert_eq!(v["query"], "定价");
    assert_eq!(v["total"], 1);
    assert_eq!(v["returned"], 1);
    assert_eq!(v["truncated"], false);
    assert!(v["scanned"].is_u64(), "scanned 要是数字");
    assert_eq!(v["capped"], false);
    // 当前版本不建索引，永远不过期。这个字段是给将来留的位，但**现在就得在**，
    // 否则将来加上去时调用方的解析代码要改。
    assert_eq!(v["stale"], false);

    // 单条结果
    let r = &v["results"][0];
    assert!(r["path"].as_str().unwrap().ends_with("定价策略.md"));
    assert_eq!(r["name"], "定价策略.md");
    assert_eq!(r["title"], "定价策略");
    assert!(r["score"].as_i64().unwrap() > 0);
    // 文件名精确命中，档位应该是 filename（camelCase！不是 matched_in）
    assert_eq!(r["matchedIn"], "filename");
    assert_eq!(r["hitCount"], 3, "标题行 + 正文两行都算命中");
    let h = &r["hits"][0];
    assert!(h["line"].as_u64().unwrap() >= 1, "行号从 1 开始");
    assert!(h["snippet"].as_str().unwrap().contains("定价"));
}

/// `total` 是**真实命中总数**，不受 `--limit` 影响；截断要如实上报。
/// 这是整个工具最重要的诚实性保证——AI 得知道自己有没有漏。
#[test]
fn limit_truncates_but_total_stays_honest() {
    let f = Fx::new("limit");
    for i in 0..5 {
        f.write(&format!("note-{i}.md"), "银杉\n");
    }
    let d = dir_arg(&f.notes());

    let o = f.run(&["search", "银杉", "--json", "--limit", "2", "--dir", &d]);
    let v = json_of(&o);
    assert_eq!(v["total"], 5, "total 必须是真实总数");
    assert_eq!(v["returned"], 2);
    assert_eq!(v["truncated"], true);
    assert_eq!(v["results"].as_array().unwrap().len(), 2);
}

/// 排序必须确定：同一条命令跑两遍，输出必须逐字节相同。
/// 不确定的话 AI 每次拿到不同的前几条，没法信任这个工具。
#[test]
fn search_output_is_deterministic() {
    let f = Fx::new("determinism");
    for n in ["a.md", "b.md", "c.md", "d.md"] {
        f.write(n, "银杉\n");
    }
    let d = dir_arg(&f.notes());
    let a = stdout(&f.run(&["search", "银杉", "--json", "--dir", &d]));
    let b = stdout(&f.run(&["search", "银杉", "--json", "--dir", &d]));
    assert_eq!(a, b, "两次输出不一致，排序不确定");
}

/// 搜不到 = 0 条结果 + 退出码 **0**。
/// 刻意不是错误码：「确实没有」是一个成功的答案。
#[test]
fn search_with_no_hits_is_success_not_error() {
    let f = Fx::new("no-hits");
    f.write("甲.md", "无关内容\n");
    let d = dir_arg(&f.notes());
    let o = f.run(&["search", "根本没写过这个词", "--json", "--dir", &d]);
    assert_eq!(code(&o), 0, "搜不到不是错误");
    let v = json_of(&o);
    assert_eq!(v["total"], 0);
    assert_eq!(v["results"].as_array().unwrap().len(), 0);
}

/// 非 JSON 模式：stdout 只放数据（仿 grep 的 `路径:行号: 摘要`），
/// 汇总行走 stderr。这样 `cathaya search x > out.txt` 里只有命中行。
#[test]
fn plain_mode_keeps_summary_out_of_stdout() {
    let f = Fx::new("plain");
    f.write("甲.md", "第一行\n命中银杉这行\n");
    let d = dir_arg(&f.notes());
    let o = f.run(&["search", "银杉", "--dir", &d]);
    assert_eq!(code(&o), 0);
    let out = stdout(&o);
    assert!(out.contains(":2: "), "应该是 路径:行号: 摘要，实际:\n{out}");
    assert!(!out.contains("共 "), "汇总行漏进 stdout 了:\n{out}");
    assert!(stderr(&o).contains("共 1 个文件命中"), "汇总要在 stderr");
}

// ===== 隐私闸门：五条命令全都得看不见 =====

/// `private: true` 是无绕过的硬闸。这个测试是整个工具的**安全底线**：
/// 五条命令逐个验，然后去掉标记确认又能看到（证明不是「什么都搜不到」的假绿）。
#[test]
fn private_note_is_invisible_to_all_five_commands() {
    let f = Fx::new("private");
    let p = f.write("机密定价.md", "---\nprivate: true\n---\n# 内部定价\n银杉\n");
    f.import_notes_dir();
    let d = dir_arg(&f.notes());
    let path_str = p.to_string_lossy().to_string();

    // search：既不出现，也**不计入 total**（否则「共 1 条但只给你 0 条」会泄露它的存在）
    let v = json_of(&f.run(&["search", "银杉", "--json", "--dir", &d]));
    assert_eq!(v["total"], 0, "私密文件不能计入 total");

    // list：同上
    let v = json_of(&f.run(&["list", "--json", "--dir", &d]));
    assert_eq!(v["total"], 0, "list 也不能列出私密文件");

    // show / path / open：退出码 3，且 stderr 要说清是被拦了而不是文件丢了
    for cmd in [
        vec!["show", &path_str],
        vec!["path", &path_str],
        vec!["open", &path_str, "--print"],
    ] {
        let o = f.run(&cmd);
        assert_eq!(code(&o), 3, "{:?} 应该被隐私闸门拦下", cmd);
        assert!(
            stderr(&o).contains("private"),
            "{:?} 的 stderr 要说清是 private 拦的，实际: {}",
            cmd,
            stderr(&o)
        );
        assert!(stdout(&o).is_empty(), "{:?} 被拦时 stdout 必须是空的", cmd);
    }

    // 反向确认：去掉标记就都能看到了
    f.write("机密定价.md", "# 内部定价\n银杉\n");
    let v = json_of(&f.run(&["search", "银杉", "--json", "--dir", &d]));
    assert_eq!(v["total"], 1, "去掉 private 标记后应该能搜到");
    assert_eq!(code(&f.run(&["path", &path_str])), 0);
}

// ===== show / path / list / open =====

#[test]
fn show_prints_content_and_json_carries_title() {
    let f = Fx::new("show");
    f.write("定价.md", "# 定价策略\n正文一句。\n");
    f.import_notes_dir();

    // 纯文本模式：stdout 就是文件原文，不多不少（方便管道）
    let o = f.run(&["show", "定价"]);
    assert_eq!(code(&o), 0, "stderr: {}", stderr(&o));
    assert_eq!(stdout(&o), "# 定价策略\n正文一句。\n");

    let v = json_of(&f.run(&["show", "定价", "--json"]));
    assert_eq!(v["name"], "定价.md");
    assert_eq!(v["title"], "定价策略");
    assert!(v["content"].as_str().unwrap().contains("正文一句"));
}

/// 按 H1 标题定位（文件名和标题不一样时也要能找到）。
#[test]
fn show_resolves_by_h1_title() {
    let f = Fx::new("by-title");
    f.write("2026-08-18-随手记.md", "# 定价策略终稿\n正文\n");
    f.import_notes_dir();
    let v = json_of(&f.run(&["show", "定价策略终稿", "--json"]));
    assert_eq!(v["name"], "2026-08-18-随手记.md");
}

#[test]
fn path_prints_absolute_path_only() {
    let f = Fx::new("path");
    f.write("甲.md", "# 甲\n");
    f.import_notes_dir();

    let o = f.run(&["path", "甲"]);
    assert_eq!(code(&o), 0, "stderr: {}", stderr(&o));
    assert_eq!(stdout(&o).trim(), f.real("甲.md"));

    let v = json_of(&f.run(&["path", "甲", "--json"]));
    assert_eq!(v["exists"], true);
}

#[test]
fn list_reports_total_and_source() {
    let f = Fx::new("list");
    f.write("甲.md", "# 甲标题\n");
    f.write("子目录/乙.md", "# 乙标题\n");
    let d = dir_arg(&f.notes());

    let v = json_of(&f.run(&["list", "--json", "--dir", &d]));
    assert_eq!(v["total"], 2);
    assert_eq!(v["returned"], 2);
    assert_eq!(v["truncated"], false);
    let files = v["files"].as_array().unwrap();
    assert_eq!(files.len(), 2);
    // source 只有 folder / recent 两个值，AI 会照着判断这篇是从哪来的
    assert_eq!(files[0]["source"], "folder");
    assert!(files[0]["title"].is_string(), "title 要带出来");

    // --limit 截断，total 照样是真实总数
    let v = json_of(&f.run(&["list", "--json", "--limit", "1", "--dir", &d]));
    assert_eq!(v["total"], 2);
    assert_eq!(v["returned"], 1);
    assert_eq!(v["truncated"], true);
    assert_eq!(v["files"].as_array().unwrap().len(), 1);
}

/// `open --print` 只打印不启动 app。测试里**绝不能**真的去启动 Cathaya：
/// CI 上没有 app，本机上会把老大正在看的窗口抢走。
#[test]
fn open_print_does_not_launch_app() {
    let f = Fx::new("open-print");
    f.write("甲.md", "# 甲\n");
    f.import_notes_dir();

    let o = f.run(&["open", "甲", "--print"]);
    assert_eq!(code(&o), 0, "stderr: {}", stderr(&o));
    assert_eq!(stdout(&o).trim(), f.real("甲.md"));

    let v = json_of(&f.run(&["open", "甲", "--print", "--json"]));
    assert_eq!(v["launched"], false, "--print 不该启动 app");
}

// ===== 退出码 =====

/// 退出码 1：**没有可搜的范围**。
///
/// 这必须和「搜到 0 条」（退出码 0）区分开——前者是「你的配置有问题」，
/// 后者是「确实没写过」。混在一起会让 AI 得出「用户笔记里没有这个」的错误结论。
#[test]
fn empty_scope_is_runtime_error_with_actionable_message() {
    let f = Fx::new("no-scope");
    // 状态目录是空的（没 folders.json），也不给 --dir
    let o = f.run(&["search", "银杉", "--json"]);
    assert_eq!(code(&o), 1, "没有范围要报运行错误，不是 0 条结果");
    assert!(stdout(&o).is_empty(), "出错时 stdout 必须是空的");
    let e = stderr(&o);
    // 报错得告诉用户怎么办，不能只说「失败」
    assert!(e.contains("--dir"), "要提示 --dir 这条出路，实际: {e}");
    assert!(e.contains("导入"), "要提示去 Cathaya 里导入文件夹，实际: {e}");
}

/// 退出码 2：用法错误（clap 自动返回）。
#[test]
fn usage_error_is_exit_two() {
    let f = Fx::new("usage");
    assert_eq!(code(&f.run(&["search"])), 2, "缺必填参数应该是用法错误");
    assert_eq!(code(&f.run(&["不存在的子命令"])), 2);
}

/// 退出码 3：找不到。stderr 要给出下一步（先 search 确认名字）。
#[test]
fn not_found_is_exit_three() {
    let f = Fx::new("404");
    f.write("甲.md", "# 甲\n");
    f.import_notes_dir();

    for cmd in [
        vec!["show", "根本没有这篇"],
        vec!["path", "根本没有这篇"],
        vec!["open", "根本没有这篇", "--print"],
    ] {
        let o = f.run(&cmd);
        assert_eq!(code(&o), 3, "{:?} 应该报找不到", cmd);
        assert!(stdout(&o).is_empty(), "{:?} 找不到时 stdout 必须是空的", cmd);
        assert!(
            stderr(&o).contains("search"),
            "{:?} 要提示用 search 找名字，实际: {}",
            cmd,
            stderr(&o)
        );
    }
}

/// `--help` 是给 AI 看的契约的一部分：它靠这个判断有哪些参数可用。
/// 五条命令必须都在 help 里露出来。
#[test]
fn help_lists_all_five_commands() {
    let f = Fx::new("help");
    let o = f.run(&["--help"]);
    assert_eq!(code(&o), 0);
    let h = stdout(&o);
    for c in ["search", "show", "path", "list", "open"] {
        assert!(h.contains(c), "--help 里少了 {c}:\n{h}");
    }
    // 隐私这条硬规矩要在 help 里写明，AI 才不会反复尝试绕过
    assert!(h.contains("private"), "--help 要说明 private 闸门:\n{h}");
}

/// 歧义提示走 stderr，stdout 仍然只有一个路径——否则管道会拿到两行。
#[test]
fn ambiguity_warning_goes_to_stderr_only() {
    let f = Fx::new("ambig");
    f.write("a/笔记.md", "# 甲\n");
    f.write("b/笔记.md", "# 乙\n");
    f.import_notes_dir();

    let o = f.run(&["path", "笔记"]);
    assert_eq!(code(&o), 0);
    assert_eq!(stdout(&o).lines().count(), 1, "stdout 只能有一行路径");
    let e = stderr(&o);
    assert!(e.contains("匹配到 2 篇"), "歧义要在 stderr 提示，实际: {e}");
}
