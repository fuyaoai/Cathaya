# 🌲 Cathaya

**English** | [简体中文](./README.zh-CN.md)

**A local document reader for macOS that stays out of your way.** Double-click a file, read it, edit
a line, close it. No vault, no sync, no accounts — Markdown is the native format, and PDF and HTML
are read just as comfortably.

![Cathaya main window](docs/screenshot.png)

## Why Cathaya

Reading should be easy, not format-locked. Markdown is the starting point because it is portable plain
text, not because it is sacred — and in practice PDF is the most common document format while HTML is
where AI-generated reports end up. All three should open. Most note apps, though, assume you are
building a knowledge system: vault, back-links, graph, cloud sync. Sometimes you just want to
double-click a `.md` in Finder, read it, fix two lines and close it. Cathaya's reference point is
Preview.app, not a note platform.

- No vault, no database, no index files on disk; no sync, no account, no telemetry
- Your files stay exactly where you put them

## Features

**Reading** — Markdown WYSIWYG (Tiptap v3): open to read, edit to save. `⌘/` switches to source mode
to see and edit the raw Markdown. PDF is embedded, HTML renders read-only (AI reports, exported
single-page apps). Light / dark / follow-system themes, zen mode (`⌘⇧Z`), three global font sizes
(`⌘+` / `⌘-` / `⌘0`), and body typography tuned for Chinese: 16px, 1.5 line height, 720px measure.

**Finding things** — `⌘P` quick open fuzzy-matches file names *and* contents in one box; `⌘⇧P`
command palette; `⌘F` in-page search. The outline panel lists H1–H3 and scrolls without moving your
cursor. The sidebar stacks a Recent list over a folder tree, virtualised for thousands of files and
correct about symlinks and Finder aliases.

**Wiki links** — `[[file name]]` (and `[[file name|alias]]`) renders as a clickable highlight, built
as editor decorations so the text on disk is never rewritten and Obsidian reads the same file
unchanged. A quiet back-links section lists which files mention this one and which ones it mentions.
The knowledge graph (`⋯` menu) clusters notes by folder, links them by wiki links and lays them out
once, with no physics simulation.

**File handling** — atomic writes with fsync, so a crash never leaves a half-written file. External
edits raise a banner and a choice, never a silent overwrite. Multi-select, drag a file onto a folder
to move it, full context menus, tabs, and `⌘⇧T` to reopen the last closed tab.

## Install

Requires **macOS 12+**. Prebuilt Apple Silicon disk images are attached to each
[GitHub Release](https://github.com/fuyaoai/Cathaya/releases) (for example `Cathaya_0.5.5_aarch64.dmg`);
builds are not notarised yet, so macOS may ask you to allow the app under System Settings › Privacy &
Security. To build from source (**Node 20+**, **pnpm**, **Rust 1.85+**):

```bash
git clone https://github.com/fuyaoai/Cathaya.git
cd Cathaya
pnpm install
pnpm tauri build        # bundle lands in src-tauri/target/release/bundle/
pnpm tauri dev          # or run the dev build
```

## The `cathaya` CLI — read-only access for AI agents

An assistant needs to search your notes without a full-text index, and without ever being handed a private one. `cathaya` is that **read-only** tool.

```bash
cd src-tauri
cargo build --release -p cathaya-cli
ln -s "$PWD/target/release/cathaya-cli" ~/.local/bin/cathaya
cathaya --version
```

> The binary is named `cathaya-cli` because the app executable already uses `cathaya` and macOS file
> systems are case-insensitive. The command you invoke is still `cathaya`, via the symlink.

Five commands (`--dir` is a global flag on all of them):

```bash
cathaya search "pricing" --json      # full-text search, ranked by relevance
cathaya show   "pricing"  --json     # print one note (path, file name or H1 title)
cathaya path   "pricing"             # print just the path, for pipes
cathaya list   --json                # list every note in scope
cathaya open   "pricing"             # open it in Cathaya (--print: don't launch)
```

- **Paging:** `search` and `list` take `--limit` / `--offset` and return `nextOffset` (`null` when done) — two pages equal one full result.
- **Stable error codes** to branch on instead of prose: `E_NOSCOPE`, `E_NOTFOUND`, `E_PRIVATE`, `E_IO`.
- **stdout is data only**; everything else goes to stderr. JSON field names are a contract.

## The `private: true` gate

Marking a note's frontmatter makes it invisible to the CLI — add `private: true` between two `---`
lines at the top of the file. The gate is evaluated on every call by re-reading the file head, never
from a cache or an index, so there is no window between "I marked it private" and "it stops being
visible". `private: yes`, `private: on` and `private: "true"` count too; unreadable files are treated
as private; and no flag, env var or argument can make the CLI return them.

## Tech stack

Tauri 2 shell (Rust), Svelte 5 + TypeScript front end, Tiptap v3 editor. `cathaya-core` holds the
pure logic and knows nothing about the GUI; the app and the CLI are both its callers, so another
entry point (an MCP server, say) needs no change to the logic.

## Development

```bash
pnpm check                                 # svelte-check: types + a11y
pnpm test                                  # vitest
cd src-tauri && cargo test --workspace     # Rust, including CLI contract tests
```

`--workspace` is not optional: `src-tauri` is a workspace root with two member crates whose tests
silently never run without it.

Releasing is one command — write the `## [x.y.z]` section in [CHANGELOG.md](CHANGELOG.md) first and
authenticate with `gh auth login`:

```bash
scripts/release.sh patch      # sync versions → commit → tag → build → dmg → release
```

## License

[Apache-2.0](LICENSE); copyright and third-party notices are in [NOTICE](NOTICE). This is the
complete product, not a feature-limited community edition — commercial offerings, if they come, will
live as separate modules.
