//! 把 macOS 红绿灯挪到我们想要的位置。
//!
//! # 为什么需要这个
//!
//! Cathaya 的侧边栏是一张悬浮卡片，卡片顶到窗口最上面，红绿灯要落在**卡片
//! 框里面**。但窗口用 `titleBarStyle: "Overlay"`，红绿灯是 AppKit 画在网页
//! 内容上面的，位置由系统定（距顶 ~14px）——卡片只要留出上边距，红绿灯就
//! 正好压在卡片的上边缘线上。CSS 完全够不着它，必须从 AppKit 这一侧挪。
//!
//! # 原理（不是私有 API）
//!
//! AppKit 用 `NSWindow.standardWindowButton(_:)` 把三颗按钮暴露出来，它们装在
//! 一个「标题栏容器视图」里（`按钮.superview().superview()`）。做两件事：
//!
//! 1. **把容器视图拉高**到 `2 × center_y`，并让它的顶边继续贴着窗口顶边。
//! 2. **把三颗按钮在容器里垂直居中** → 按钮中心距窗口顶 = 容器高 / 2 = center_y。
//!
//! 全是公开 API（改一个视图的 frame），Hoppscotch / tauri-plugin-decorum 等
//! 都在用同一套做法。我们没引入那个插件，因为它为了「窗口大小变化后重新摆位」
//! 整整替换了一个 NSWindowDelegate（300 行 unsafe + 依赖已停维护的 `cocoa`
//! crate）。Tauri 自己就给了 `WindowEvent::Resized`，用它重摆一次就够了，
//! 所以这里只有下面这一个函数是 unsafe 的。
//!
//! # ⚠️ 必须在这些时机重新调用
//!
//! AppKit 在窗口尺寸变化时会**重新布局标题栏容器**，把我们的改动冲掉。
//! 所以除了启动，`WindowEvent::Resized` 也要调（进/出全屏同样会发这个事件）。
//! 少调一处的症状是「红绿灯自己跳回默认位置」。
//!
//! # 依赖说明
//!
//! `objc2` / `objc2-app-kit` / `objc2-foundation` **本来就在依赖树里**
//! （tauri 和 wry 用它们），版本和 Cargo.lock 里已锁的一致，所以显式依赖
//! 不会多编译任何东西。

#![cfg(target_os = "macos")]

use std::ffi::c_void;

use objc2_app_kit::{NSWindow, NSWindowButton};

/// 最左那颗按钮的左边距。
///
/// macOS 默认 20。2026-12-08 从 17 调回 21：窗口圆角在 macOS 26 加大到 ~26px，
/// 17 会让最左那颗红灯压在圆弧的转弯处，看着"顶"在角上；21 落在圆弧内侧，
/// 和圆角同心感更强。横向只平移，间距仍读系统值（见下面 offsets）。
///
/// ⚠️ 改这个要同步 `src/App.svelte` 里 `.window-actions` 的 left。
pub const PAD_X: f64 = 21.0;

/// 三颗按钮的垂直中心距窗口顶部多少 px。
///
/// = 卡片上边距 + 卡片顶部留白的一半（CSS 里的
/// `--cathaya-card-gap` + `--cathaya-titlebar-h` / 2）。
/// **改 CSS 那两个变量的话这里要跟着改**，否则红绿灯又会跨在卡片边上。
///
/// 现在 = 8 + 40/2 = 28：按钮直径 12，顶边落在 22，离卡片上边缘（y=8）还有
/// 14px，肉眼看是「稳稳待在卡片里」而不是「贴着边」。
///
/// 右侧那组图标按钮用 `top: card-gap + height/2` 定位，所以**自动**和这里齐平；
/// 这也是为什么竖向不要单独去调按钮，只调这个常量。
pub const CENTER_Y: f64 = 8.0 + 40.0 / 2.0;

/// 摆一次红绿灯。`ns_window` 来自 `tauri::WebviewWindow::ns_window()`。
///
/// 拿不到按钮（无边框窗口 / 未来 macOS 改了视图层级）时**静默返回**：
/// 红绿灯位置不对只是难看，不值得让 app 起不来。
pub fn position(ns_window: *mut c_void, x: f64, center_y: f64) {
    if ns_window.is_null() {
        return;
    }
    // SAFETY: 指针来自 Tauri 的 ns_window()，是活着的 NSWindow；
    // 本函数只在主线程调用（setup 和 window 事件回调都在主线程）。
    let window: &NSWindow = unsafe { &*(ns_window as *const NSWindow) };

    let Some(close) = window.standardWindowButton(NSWindowButton::CloseButton) else {
        return;
    };
    let Some(mini) = window.standardWindowButton(NSWindowButton::MiniaturizeButton) else {
        return;
    };
    let Some(zoom) = window.standardWindowButton(NSWindowButton::ZoomButton) else {
        return;
    };

    // 按钮 → 其容器 → 标题栏容器视图。层级变了就放弃，不猜。
    // SAFETY: superview 在 objc2 里是 unsafe 的（返回的视图可能被别处改动），
    // 我们只读它的 frame、再写回一个 frame，都在主线程同步做完。
    let container = unsafe { close.superview().and_then(|v| v.superview()) };
    let Some(container) = container else {
        return;
    };

    let button_h = close.frame().size.height;
    let bar_h = center_y * 2.0;

    // Cocoa 的坐标原点在**左下角**，所以「顶边贴窗口顶边」= origin.y 要算成
    // 窗口高 − 容器高。写成 `origin.y = 0` 会把标题栏摆到窗口底部去。
    let mut rect = container.frame();
    rect.size.height = bar_h;
    rect.origin.y = window.frame().size.height - bar_h;
    container.setFrame(rect);

    // 横向间距不写死：读三颗按钮当前的相对位置，整体平移。
    // 写死 20 的话，哪天系统调了间距我们就把它掰回旧样子了。
    let base_x = close.frame().origin.x;
    let offsets = [
        0.0,
        mini.frame().origin.x - base_x,
        zoom.frame().origin.x - base_x,
    ];
    let y = (bar_h - button_h) / 2.0;

    for (button, dx) in [&close, &mini, &zoom].into_iter().zip(offsets) {
        let mut origin = button.frame().origin;
        origin.x = x + dx;
        origin.y = y;
        button.setFrameOrigin(origin);
    }
}
