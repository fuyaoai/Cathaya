//! `cathaya` CLI —— 让外部 AI 检索用户的 Markdown 知识库（PRD §13.5）
//!
//! # 这个工具存在的理由
//!
//! 没有它的时候，AI 助手要「从我笔记里找找关于 X 的内容」只能一个文件一个文件
//! 地翻、靠猜关键词——慢、漏、贵。有了它，一条命令拿到排好序的结果，而且
//! 知道自己有没有漏（`total` / `truncated` 字段如实上报）。
//!
//! 和 PRD §13.2「AI 进编辑器帮用户写」是**相反方向**：那个是 AI 进来，
//! 这个是知识出去。
//!
//! # 硬规矩（每条都有理由，别为了方便破掉）
//!
//! - **只读，绝不写。** 这个二进制里不存在任何写文件的调用。用户的知识 100%
//!   活在 .md 里，一个给 AI 调用的工具有写权限就是在赌 AI 不犯错。
//! - **stdout 只放数据，诊断信息全走 stderr。** AI 会 `cathaya search x > out.json`
//!   然后解析，任何提示文字漏进 stdout 都会让 JSON 解析失败。
//! - **`--json` 的字段是锁死的契约，只准加不准改不准删。** AI 那边的代码/提示词
//!   是照着字段名写的，改字段名等于静默弄坏所有调用方。
//! - **`private: true` 是无绕过的硬闸。** 没有任何参数能让被标记的笔记露出来。
//! - **不要求 app 在运行。** 只有 `open` 例外（它本来就是要把 app 拉到前台）。
//! - **刻意只有 5 条命令，不要扩张。** 每加一条都是给 AI 增加选择负担，也是
//!   给「只读」这条不变量增加被破掉的机会。
//!
//! # 退出码
//!
//! | 码 | 含义 |
//! |---|---|
//! | 0 | 成功 |
//! | 1 | 运行错误（没有可搜范围、IO 失败） |
//! | 2 | 用法错误（clap 自动返回） |
//! | 3 | 找不到，或被隐私闸门拦下 |
//! | 4 | 保留给「索引不可用」（当前版本不建索引，用不上） |

use std::io::Write;
use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use serde_json::json;

use cathaya_core::frontmatter::extract_h1;
use cathaya_core::resolve::{resolve_note, Resolved};
use cathaya_core::scope::{default_state_dir, read_recent_paths, resolve_scope, Scope};
use cathaya_core::search::{list_candidates, search_ranked, FileHit};

const EXIT_OK: u8 = 0;
const EXIT_RUNTIME: u8 = 1;
const EXIT_NOT_FOUND: u8 = 3;

#[derive(Parser)]
#[command(
    name = "cathaya",
    version,
    about = "只读检索 Cathaya 知识库里的 Markdown 笔记",
    long_about = "只读检索 Cathaya 知识库里的 Markdown 笔记。\n\n\
        搜索范围默认取 Cathaya 里已导入的文件夹 + 最近打开过的文件，\n\
        所以和你在侧边栏看到的范围一致，不需要额外配置。用 --dir 可以显式限定。\n\n\
        标了 frontmatter `private: true` 的笔记对这个工具**完全不可见**，\n\
        没有任何参数能让它露出来。\n\n\
        这个工具从不写任何文件。"
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// 全文搜索，按相关度排序
    Search {
        /// 要搜的词（大小写不敏感的子串匹配）
        query: String,
        /// 返回多少条。不影响扫描范围——total 永远是真实命中总数
        #[arg(short, long, default_value_t = 10)]
        limit: usize,
        /// 只搜这些目录，完全取代已导入文件夹（可重复）
        #[arg(long, value_name = "PATH")]
        dir: Vec<PathBuf>,
        /// 输出 JSON（给程序/AI 用；不加则输出给人看的紧凑文本）
        #[arg(long)]
        json: bool,
    },
    /// 打印一篇笔记的全文
    Show {
        /// 路径、文件名（扩展名可省）、或 H1 标题
        note: String,
        #[arg(long)]
        json: bool,
    },
    /// 只打印一篇笔记的绝对路径（方便管道给别的工具）
    Path {
        note: String,
        #[arg(long)]
        json: bool,
    },
    /// 列出范围内所有可搜的笔记
    List {
        /// 最多列多少条（默认全部）
        #[arg(short, long)]
        limit: Option<usize>,
        #[arg(long, value_name = "PATH")]
        dir: Vec<PathBuf>,
        #[arg(long)]
        json: bool,
    },
    /// 在 Cathaya 里打开一篇笔记
    Open {
        note: String,
        /// 只打印会打开哪个文件，不真的启动 app
        #[arg(long)]
        print: bool,
        #[arg(long)]
        json: bool,
    },
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    let code = match cli.command {
        Command::Search {
            query,
            limit,
            dir,
            json,
        } => cmd_search(&query, limit, &dir, json),
        Command::Show { note, json } => cmd_show(&note, json),
        Command::Path { note, json } => cmd_path(&note, json),
        Command::List { limit, dir, json } => cmd_list(limit, &dir, json),
        Command::Open { note, print, json } => cmd_open(&note, print, json),
    };
    ExitCode::from(code)
}

// ===== 范围 =====

/// 拿到这次要搜的范围。范围为空是**运行错误**而不是「0 条结果」——
/// 两者对 AI 来说意义完全不同：前者是「你的配置有问题」，后者是「确实没有」。
/// 混在一起会让 AI 得出「用户笔记里没写过这个」的错误结论。
fn load_scope(overrides: &[PathBuf]) -> Result<(Scope, Vec<PathBuf>), String> {
    let state = default_state_dir().ok_or_else(|| "拿不到 HOME，无法定位 Cathaya 的状态目录".to_string())?;
    let scope = resolve_scope(&state, overrides);
    if scope.is_empty() {
        return Err(format!(
            "没有可搜索的范围。\n\
             要么先在 Cathaya 里导入文件夹（侧边栏 ⋯ → 添加文件夹），\n\
             要么用 --dir <路径> 显式指定。\n\
             （已查看状态目录：{}）",
            state.display()
        ));
    }
    // 「最近打开」列表用于搜索加分。即使 --dir 限定了范围也照样读——
    // 加分只影响同档位内部的排序，不会把范围外的文件带进来。
    let recent = read_recent_paths(&state);
    Ok((scope, recent))
}

// ===== search =====

fn cmd_search(query: &str, limit: usize, dirs: &[PathBuf], as_json: bool) -> u8 {
    let (scope, recent) = match load_scope(dirs) {
        Ok(v) => v,
        Err(e) => return fail(&e),
    };
    let out = search_ranked(&scope, query, limit, &recent);
    let truncated = out.total > out.files.len();

    if as_json {
        // ⚠️ 字段名是锁死的契约（PRD §13.5）。只准加字段。
        let payload = json!({
            "query": query,
            "total": out.total,
            "returned": out.files.len(),
            "truncated": truncated,
            "scanned": out.scanned,
            "capped": out.capped,
            // 当前版本每次全量扫描、不建索引，所以永远不会「过期」。
            // 这个字段是给将来上索引留的位，现在恒为 false（见 PRD §13.5）。
            "stale": false,
            "results": out.files.iter().map(hit_json).collect::<Vec<_>>(),
        });
        print_json(&payload);
    } else {
        // 给人看的紧凑格式，仿 grep：路径:行号: 摘要
        for f in &out.files {
            if f.hits.is_empty() {
                println!("{}  [{}]", f.path, f.matched_in.as_str());
            } else {
                for h in &f.hits {
                    println!("{}:{}: {}", f.path, h.line, h.snippet);
                }
            }
        }
        // 汇总走 stderr：这样 `cathaya search x > out.txt` 里只有数据
        if truncated {
            eprintln!(
                "— 共 {} 个文件命中，只显示前 {} 个（--limit 可调）",
                out.total,
                out.files.len()
            );
        } else {
            eprintln!("— 共 {} 个文件命中", out.total);
        }
        if out.capped {
            eprintln!("⚠️  文件太多，没扫完（上限 {} 个文件）", out.scanned);
        }
    }
    EXIT_OK
}

fn hit_json(f: &FileHit) -> serde_json::Value {
    json!({
        "path": f.path,
        "name": f.name,
        "title": f.title,
        "score": f.score,
        "matchedIn": f.matched_in.as_str(),
        "hitCount": f.hit_count,
        "hits": f.hits.iter().map(|h| json!({"line": h.line, "snippet": h.snippet})).collect::<Vec<_>>(),
    })
}

// ===== show / path / open =====

/// 三条命令共用的定位 + 报错。
fn locate(note: &str) -> Result<PathBuf, u8> {
    let (scope, _recent) = match load_scope(&[]) {
        Ok(v) => v,
        Err(e) => return Err(fail(&e)),
    };
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    match resolve_note(&scope, note, &cwd) {
        Resolved::Found { path, others } => {
            // 歧义提示走 stderr，绝不污染 stdout
            if !others.is_empty() {
                eprintln!(
                    "⚠️  「{}」匹配到 {} 篇，用了字典序第一篇：{}",
                    note,
                    others.len() + 1,
                    path.display()
                );
                for o in &others {
                    eprintln!("    其他匹配：{}", o.display());
                }
            }
            Ok(path)
        }
        Resolved::NotFound => {
            eprintln!("找不到「{}」。可以先用 cathaya search 确认它的名字。", note);
            Err(EXIT_NOT_FOUND)
        }
        // 刻意用和 NotFound 同一个退出码，但消息说清是被拦了——
        // 用户自己在终端里查的时候得知道文件没丢，是自己标了 private。
        Resolved::Private(_) => {
            eprintln!(
                "「{}」被标记为 private，不对外提供内容（frontmatter 里 `private: true`）。",
                note
            );
            Err(EXIT_NOT_FOUND)
        }
    }
}

fn cmd_show(note: &str, as_json: bool) -> u8 {
    let path = match locate(note) {
        Ok(p) => p,
        Err(c) => return c,
    };
    let content = match std::fs::read_to_string(&path) {
        Ok(c) => c,
        Err(e) => return fail(&format!("读不了 {}：{}", path.display(), e)),
    };
    if as_json {
        print_json(&json!({
            "path": path.to_string_lossy(),
            "name": file_name(&path),
            "title": extract_h1(&content),
            "content": content,
        }));
    } else {
        print!("{}", content);
    }
    EXIT_OK
}

fn cmd_path(note: &str, as_json: bool) -> u8 {
    let path = match locate(note) {
        Ok(p) => p,
        Err(c) => return c,
    };
    if as_json {
        print_json(&json!({
            "path": path.to_string_lossy(),
            "exists": path.is_file(),
        }));
    } else {
        println!("{}", path.display());
    }
    EXIT_OK
}

fn cmd_open(note: &str, print_only: bool, as_json: bool) -> u8 {
    let path = match locate(note) {
        Ok(p) => p,
        Err(c) => return c,
    };
    let mut launched = false;
    if !print_only {
        // Cathaya 已经注册了 .md 的文件关联，`open -a` 会把 app 拉到前台并打开这一篇。
        // 用 -a 指定 app 而不是裸 `open <文件>`，是为了不受用户默认编辑器设置的影响。
        match std::process::Command::new("open")
            .arg("-a")
            .arg("Cathaya")
            .arg(&path)
            .status()
        {
            Ok(s) if s.success() => launched = true,
            Ok(s) => {
                eprintln!("启动 Cathaya 失败（退出码 {:?}）。它装在 /Applications 里吗？", s.code());
            }
            Err(e) => {
                eprintln!("启动 Cathaya 失败：{}", e);
            }
        }
    }
    if as_json {
        print_json(&json!({
            "path": path.to_string_lossy(),
            "launched": launched,
        }));
    } else {
        // 不管有没有启动成功都打印路径：失败信息已经在 stderr 说了，
        // stdout 保持「一行一个路径」的稳定形状，方便管道。
        println!("{}", path.display());
    }
    if !print_only && !launched {
        return EXIT_RUNTIME;
    }
    EXIT_OK
}

// ===== list =====

fn cmd_list(limit: Option<usize>, dirs: &[PathBuf], as_json: bool) -> u8 {
    let (scope, _recent) = match load_scope(dirs) {
        Ok(v) => v,
        Err(e) => return fail(&e),
    };
    let (all, capped) = list_candidates(&scope);

    // 隐私过滤：和搜索一样，被拦下的既不出现也不计入总数。
    let mut rows: Vec<serde_json::Value> = Vec::new();
    let mut plain: Vec<String> = Vec::new();
    let mut total = 0usize;
    for (p, from_recent) in &all {
        let Ok(content) = std::fs::read_to_string(p) else {
            continue;
        };
        if cathaya_core::frontmatter::has_private_flag(&content) {
            continue;
        }
        total += 1;
        if let Some(n) = limit {
            if total > n {
                continue;
            }
        }
        if as_json {
            rows.push(json!({
                "path": p.to_string_lossy(),
                "name": file_name(p),
                "title": extract_h1(&content),
                "source": if *from_recent { "recent" } else { "folder" },
            }));
        } else {
            plain.push(p.to_string_lossy().to_string());
        }
    }

    let returned = limit.map(|n| total.min(n)).unwrap_or(total);
    if as_json {
        print_json(&json!({
            "total": total,
            "returned": returned,
            "truncated": returned < total,
            "capped": capped,
            "files": rows,
        }));
    } else {
        for p in &plain {
            println!("{}", p);
        }
        eprintln!("— 共 {} 篇", total);
        if returned < total {
            eprintln!("  （只显示前 {} 篇，--limit 可调）", returned);
        }
    }
    EXIT_OK
}

// ===== 工具 =====

fn file_name(p: &std::path::Path) -> String {
    p.file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default()
}

/// 所有错误都走 stderr，返回运行错误码。
fn fail(msg: &str) -> u8 {
    eprintln!("{}", msg);
    EXIT_RUNTIME
}

/// JSON 输出统一走这里，保证 stdout 里只有一个 JSON 文档。
fn print_json(v: &serde_json::Value) {
    let mut out = std::io::stdout().lock();
    // 用紧凑格式：给 AI 看的，缩进只是白烧 token
    let _ = serde_json::to_writer(&mut out, v);
    let _ = out.write_all(b"\n");
}
