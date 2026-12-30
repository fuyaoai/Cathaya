# Changelog

All notable changes to this project are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
version numbers follow [Semantic Versioning](https://semver.org/).

> There are no tags between 0.0.x and 0.1.0. The earlier commits (2026-08-06 →
> 2026-12-08) are development milestones and were never released; 0.1.0 is the
> first numbered release.

---

## [0.5.5] - 2026-12-16

### Fixed

- Text directly after an image (`![](a.png)some text`) is no longer merged into
  the same line on save. Image nodes now carry their own serializer that closes
  the block, so blank lines around images survive a round trip.

---

## [0.5.4] - 2026-12-16

### Fixed

- Relative image paths in Markdown now render. They are resolved to local asset
  URLs at render time, supporting `../`, absolute paths, `file://` and
  percent-encoded non-ASCII paths; external links and `data:`/`asset:` are left
  untouched.
- Saving no longer percent-encodes non-ASCII characters inside image links — the
  original path is decoded on parse and kept verbatim, and `asset://` is never
  written into your document.

---

## [0.5.3] - 2026-12-15

### Fixed

- A newly created file shows up in the sidebar immediately. Directory listings
  became reactive, and stale content is kept until the fresh listing arrives so
  the tree no longer flashes empty.
- In multi-tab mode, the tab bar "+" / ⌘T / the command palette now open an
  editable draft instead of the welcome page.

---

## [0.5.2] - 2026-12-15

### Fixed

- In single-file mode (tabs disabled in settings), every "new file" entry point
  did nothing. Creating a draft now flushes the current file and resets the
  single tab; if the flush fails, nothing is reset so no text is lost.

---

## [0.5.1] - 2026-12-10

### Added

- The current version number is shown in the sidebar footer, read from the Tauri
  app config compiled into the binary.

### Fixed

- Defined the `--cathaya-faint` color token that eight places already
  referenced, so secondary text is actually faint instead of silently falling
  back to an inherited color (light and dark values both set).

---

## [0.5.0] - 2026-12-10

### Changed

- The knowledge graph is now "folders are planets": every imported folder
  clusters its own files, wiki links draw edges between planets, and the layout
  is computed once — no physics, no warm-up wait, no `d3-force` or Web Worker.
  All nodes are drawn, not just the linked ones.

### Fixed

- Creating a new note focuses the title line, so the first keystroke no longer
  lands in the wrong place.
- A title-only draft is saved instead of being discarded when you switch away.
- After a draft is materialized, the body content is saved as expected.

---

## [0.4.0] - 2026-12-10

The knowledge graph was rebuilt from scratch for interactive exploring.

### Added

- Force-directed layout (d3-force) running in a Web Worker, so the main thread
  only draws and the graph is visible in under 300 ms.
- Canvas 2D rendering with batched paths, per-folder colors from an 8-color
  palette, and force parameters auto-scaled from the canvas/node count.
- Zoom to cursor, drag to pan, drag nodes (neighbors follow), hover to
  highlight neighbors, click to open, Esc to close.

---

## [0.3.3] - 2026-12-10

### Fixed

- Graphs with thousands of nodes rendered blank: the force layout pushed the
  bounding box to ~230,000px, collapsing the fit scale to 0.002 and every node
  to ~0.01px — with no error. Above 260 nodes the layout now falls back to a
  static spiral, and layout invariants (fits canvas, finite coordinates, no
  overlap, boundary sizes) are covered by tests.

---

## [0.3.2] - 2026-12-10

### Changed

- The knowledge graph moved to the top bar so it is reachable even with no file
  open, and it now draws on an opaque background.

---

## [0.3.1] - 2026-12-10

### Fixed

- Fixed an abort-on-launch crash: wiki-link scanning indexed UTF-8 text by byte
  offset and panicked on files ending with a code fence. The scan now iterates
  by char, and the command is wrapped so a parse failure degrades to "no wiki
  links" rather than taking down the app.

---

## [0.3.0] - 2026-12-10

Wiki links and a graph, without turning Cathaya into a note-taking app.

### Added

- `[[file name]]` (and `[[file name|alias]]`) renders as a clickable
  highlight. Implemented as editor decorations, so the characters on disk are
  never rewritten.
- A back-links section at the end of a document lists files that mention it and
  files it mentions; it is omitted entirely when there is nothing to show.
- A knowledge graph drawn from the wiki links, plus a single-pass scan
  (`scan_wiki_links`) that builds it in memory — no index files are written to
  disk, and `[[...]]` inside code blocks or inline code is skipped.

---

## [0.2.0] - 2026-12-09

An iteration round on creating notes, typography and large documents.

### Added

- New notes are in-memory drafts and only touch the disk on first input: close
  an empty draft and nothing is left behind.
- The title is an editable first line of the body, and you can choose where a
  new note is created.
- One-click auto-splitting for very long paragraphs, plus a notice when a file
  no longer exists instead of a garbled error.

### Changed

- Typography realigned with Notion metrics (line height, paragraph spacing,
  720px measure, system font stack), a concentric corner-radius scale, the ⋯
  menu moved to the window's top-right corner, and `content-visibility` for
  large documents.

---

## [0.1.0] - 2026-12-08

The first numbered release: the app becomes comfortable, and the CLI becomes
usable by AI agents.

### Fixed

- ⌘F in-page search accepted only one character at a time.
- External edits are no longer silently overwritten: saving now compares
  against the file on disk (compare-and-swap) and surfaces a conflict instead.
- Open tabs and expanded folders are restored on launch.

### Changed

- Body typography retuned for Chinese text, a global three-step font size, a
  single selection style (one accent tint, no second visual language), a
  six-step font-size token scale, and a quieter save indicator.

### Added

- `cathaya` CLI supports paging (`--offset`, `nextOffset`), stable machine error
  codes (`E_NOSCOPE`, `E_NOTFOUND`, `E_PRIVATE`, `E_IO`) and `--dir` as a
  global flag.
- Cold start no longer prefetches the full text of 30 recent files; snippets are
  read only for the rows that are actually rendered.

---

## Before 0.1.0

Development milestones (2026-08-06 → 2026-11), never released:

- Tauri 2 + Svelte 5 shell, window chrome and traffic lights, light/dark/system
  themes.
- Tiptap v3 editor with Markdown round-trip, atomic writes and fsync.
- Sidebar with virtual scrolling, folder tree, symlink handling, multi-select,
  context menus and drag-and-drop.
- Quick open (⌘P), command palette (⌘⇧P), in-page search (⌘F), tabs.
- Design token pass, PDF export templates, read-only HTML rendering, zen mode,
  and the split into `cathaya-core` + `cathaya-cli`.
