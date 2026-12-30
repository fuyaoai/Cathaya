#!/usr/bin/env bash
#
# Release one version. A single command: sync the version files, commit, tag,
# build, package a dmg, and publish a GitHub Release.
#
# Usage:
#   scripts/release.sh patch                      # 0.5.1 -> 0.5.2  (default; almost always this one)
#   scripts/release.sh minor --confirmed          # 0.5.1 -> 0.6.0  (bigger changes, needs confirmation)
#   scripts/release.sh 0.6.0 --confirmed         # release a specific version
#
# Policy: patch is the default. Bug fixes, styling, copy and performance work
# all ship as patch releases. The middle digit is reserved for changes users
# clearly feel as a new capability, so `minor` / `major` require `--confirmed`.
#
# Write the `## [x.y.z]` section in CHANGELOG.md before releasing. Release notes
# are written for humans and are not assembled from commit messages; this script
# only copies that section into the GitHub Release.
#
# Why not the dmg bundler shipped with `pnpm tauri build`: its bundle_dmg.sh lays
# out the Finder window with AppleScript, which fails whenever the project path
# contains spaces or non-ASCII characters. `hdiutil` below is more predictable
# and independent of AppleScript permissions. The trade-off is no background
# image and no "drag here" arrow.
#
# Requirements: pnpm, a Rust toolchain, and an authenticated GitHub CLI
# (`gh auth login`), or GH_TOKEN set in the environment.

set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$PWD"

red()   { printf '\033[31m%s\033[0m\n' "$*"; }
green() { printf '\033[32m%s\033[0m\n' "$*"; }
blue()  { printf '\033[34m%s\033[0m\n' "$*"; }

# ---------- 1. resolve the version ----------
CURRENT=$(python3 -c "import json;print(json.load(open('package.json'))['version'])")

# Guard: minor / major are structural bumps and must be confirmed explicitly.
if [ "${1:-}" = "minor" ] || [ "${1:-}" = "major" ]; then
  if [ "${2:-}" != "--confirmed" ]; then
    red "refusing to bump ${1}: the middle digit is meant to stay rare."
    echo
    echo "   Use patch by default (third digit) — that covers most changes:"
    echo "     scripts/release.sh patch"
    echo
    echo "   If this really is a big change and you want ${1}, confirm explicitly:"
    echo "     scripts/release.sh ${1} --confirmed"
    exit 1
  fi
fi

case "${1:-}" in
  patch|minor|major)
    NEW=$(python3 - "$CURRENT" "$1" <<'PY'
import sys
cur, kind = sys.argv[1], sys.argv[2]
a, b, c = (int(x) for x in cur.split("."))
if kind == "patch": c += 1
elif kind == "minor": b, c = b + 1, 0
else: a, b, c = a + 1, 0, 0
print(f"{a}.{b}.{c}")
PY
)
    ;;
  [0-9]*.[0-9]*.[0-9]*)
    NEW="$1"
    ;;
  *)
    red "usage: scripts/release.sh <x.y.z | patch | minor | major>"
    exit 1
    ;;
esac

blue "version: $CURRENT -> $NEW"

# ---------- 2. pre-flight checks ----------
if ! grep -q "^## \[$NEW\]" CHANGELOG.md; then
  red "CHANGELOG.md has no \"## [$NEW]\" section. Write the release notes first."
  exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
  red "Working tree has uncommitted changes. Commit (or stash) them before releasing:"
  git status --short
  exit 1
fi

# ---------- 3. sync the four version files ----------
python3 - "$NEW" <<'PY'
import json, re, sys, pathlib
new = sys.argv[1]

p = pathlib.Path("package.json")
d = json.loads(p.read_text(encoding="utf-8"))
d["version"] = new
p.write_text(json.dumps(d, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

p = pathlib.Path("src-tauri/tauri.conf.json")
s = p.read_text(encoding="utf-8")
s = re.sub(r'("version"\s*:\s*")[^"]+(")', rf"\g<1>{new}\g<2>", s, count=1)
p.write_text(s, encoding="utf-8")

p = pathlib.Path("src-tauri/Cargo.toml")
s = p.read_text(encoding="utf-8")
s = re.sub(r'(?m)^(version\s*=\s*")[^"]+(")', rf"\g<1>{new}\g<2>", s, count=1)
p.write_text(s, encoding="utf-8")

# Cargo.lock must track this package's version too, otherwise cargo treats the
# lockfile as stale.
p = pathlib.Path("src-tauri/Cargo.lock")
if p.exists():
    s = p.read_text(encoding="utf-8")
    s = re.sub(r'(?m)^(name = "cathaya"\nversion = ")[^"]+(")', rf"\g<1>{new}\g<2>", s, count=1)
    p.write_text(s, encoding="utf-8")
print("versions synced: package.json / tauri.conf.json / Cargo.toml / Cargo.lock")
PY

# ---------- 4. commit + tag ----------
git add package.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock CHANGELOG.md
git commit -q -m "chore(release): v$NEW"
git tag -a "v$NEW" -m "v$NEW"
green "committed and tagged: v$NEW"

# ---------- 5. build ----------
blue "building (about 1-2 minutes)…"
PATH="$HOME/.cargo/bin:$PATH" pnpm tauri build 2>&1 | grep -E "Finished|error\[" || true

APP="src-tauri/target/release/bundle/macos/Cathaya.app"
[ -d "$APP" ] || { red "build artifact missing: $APP"; exit 1; }

# ---------- 6. package the dmg ----------
DMG="src-tauri/target/release/bundle/dmg/Cathaya_${NEW}_aarch64.dmg"
rm -f "$DMG"
hdiutil create -volname "Cathaya" -srcfolder "$APP" -format UDZO "$DMG" >/dev/null
green "dmg: $DMG ($(du -h "$DMG" | cut -f1))"

# ---------- 7. publish the GitHub Release ----------
NOTES=$(mktemp)
python3 - "$NEW" > "$NOTES" <<'PY'
import re, sys
new = sys.argv[1]
s = open("CHANGELOG.md", encoding="utf-8").read()
m = re.search(rf"^## \[{re.escape(new)}\].*?$(.*?)(?=^## \[|\Z)", s, re.M | re.S)
print((m.group(1).strip() if m else "See CHANGELOG.md"))
PY

if ! command -v gh >/dev/null 2>&1; then
  rm -f "$NOTES"
  red "the GitHub CLI 'gh' is not installed. Install it (https://cli.github.com) and run: gh auth login"
  exit 1
fi

GH_TOKEN="${GH_TOKEN:-$(gh auth token 2>/dev/null || true)}"
if [ -z "$GH_TOKEN" ]; then
  rm -f "$NOTES"
  red "no GitHub credentials found. Run 'gh auth login', or export GH_TOKEN, then re-run this script."
  exit 1
fi
export GH_TOKEN

git push origin main
git push origin "v$NEW"
gh release create "v$NEW" \
  --title "v$NEW" \
  --notes-file "$NOTES" \
  "$DMG#Cathaya ${NEW} (Apple Silicon)"
rm -f "$NOTES"

green "✓ released: https://github.com/fuyaoai/Cathaya/releases/tag/v$NEW"
