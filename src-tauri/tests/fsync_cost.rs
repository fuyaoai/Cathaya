//! 测量 fsync 的真实代价，用来决定「原子写要不要加 sync_all」。
//!
//! 为什么必须先测：macOS 上 Rust 的 `File::sync_all()` 到底走 `fsync` 还是
//! `fcntl(F_FULLFSYNC)`，我没有本地源码可查，不打算靠印象下结论。
//! 两者差别巨大——F_FULLFSYNC 会强制刷穿硬盘缓存，可能是几十毫秒级。
//!
//! 这个数字决定策略：Cathaya 的自动保存是 1.5 秒防抖，连续打字时会反复落盘。
//! 如果单次 fsync 是亚毫秒级，无脑加就行；如果是几十毫秒，加在自动保存路径上
//! 会造成用户能感觉到的顿挫，那就只能加在写得少的地方（settings.json）。
//!
//! 跑法：cargo test --test fsync_cost -- --nocapture

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::time::Instant;

fn tmp_dir() -> PathBuf {
    let p = std::env::temp_dir().join(format!(
        "cathaya-fsync-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir_all(&p).unwrap();
    p
}

/// 造一份接近真实笔记体积的内容（约 40 KB 中文）
fn sample_content() -> String {
    "这是一段用来测试的中文正文，长度接近一篇真实的笔记。".repeat(800)
}

#[test]
fn measure_fsync_cost() {
    let dir = tmp_dir();
    let content = sample_content();
    let rounds = 30;

    println!("\n=== fsync 代价实测 ===");
    println!("内容体积: {} 字节", content.len());
    println!("轮数: {}\n", rounds);

    // 方案 A：现状——写 tmp + rename，不 fsync
    let mut total_a = std::time::Duration::ZERO;
    for i in 0..rounds {
        let target = dir.join(format!("a{}.md", i));
        let tmp = dir.join(format!("a{}.md.tmp", i));
        let t = Instant::now();
        fs::write(&tmp, &content).unwrap();
        fs::rename(&tmp, &target).unwrap();
        total_a += t.elapsed();
    }

    // 方案 B：写 tmp + sync_all(文件) + rename
    let mut total_b = std::time::Duration::ZERO;
    for i in 0..rounds {
        let target = dir.join(format!("b{}.md", i));
        let tmp = dir.join(format!("b{}.md.tmp", i));
        let t = Instant::now();
        {
            let mut f = OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .open(&tmp)
                .unwrap();
            f.write_all(content.as_bytes()).unwrap();
            f.sync_all().unwrap();
        }
        fs::rename(&tmp, &target).unwrap();
        total_b += t.elapsed();
    }

    // 方案 C：B 再加上「rename 之后 fsync 父目录」
    // 这一步保证的是「rename 这个目录项变更本身」也落盘了。
    let mut total_c = std::time::Duration::ZERO;
    let mut dir_fsync_supported = true;
    for i in 0..rounds {
        let target = dir.join(format!("c{}.md", i));
        let tmp = dir.join(format!("c{}.md.tmp", i));
        let t = Instant::now();
        {
            let mut f = OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .open(&tmp)
                .unwrap();
            f.write_all(content.as_bytes()).unwrap();
            f.sync_all().unwrap();
        }
        fs::rename(&tmp, &target).unwrap();
        match File::open(&dir).and_then(|d| d.sync_all()) {
            Ok(()) => {}
            Err(e) => {
                dir_fsync_supported = false;
                println!("父目录 fsync 失败: {}", e);
            }
        }
        total_c += t.elapsed();
    }

    let avg = |d: std::time::Duration| d.as_secs_f64() * 1000.0 / rounds as f64;
    println!("A 现状（write + rename，无 fsync）      : {:.3} ms/次", avg(total_a));
    println!("B 加 sync_all(文件)                     : {:.3} ms/次", avg(total_b));
    println!(
        "C 再加 fsync(父目录)                    : {:.3} ms/次  (父目录 fsync 可用: {})",
        avg(total_c),
        dir_fsync_supported
    );
    println!(
        "\nfsync 净增成本: B-A = {:.3} ms, C-A = {:.3} ms",
        avg(total_b) - avg(total_a),
        avg(total_c) - avg(total_a)
    );
    println!("=== 判断基准：净增 > 5ms 就不该加在 1.5 秒防抖的自动保存路径上 ===\n");

    let _ = fs::remove_dir_all(&dir);
}
