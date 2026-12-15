#!/usr/bin/env bash
#
# 发一个版本。一条命令做完：改版本号 → 提交 → 打 tag → 构建 → 打 dmg → 发 GitHub Release。
#
# 用法：
#   scripts/release.sh patch                      # 0.5.1 → 0.5.2  ← 99% 的情况用这个
#   scripts/release.sh minor --confirmed          # 0.5.1 → 0.6.0  ← 大改动才用，需显式确认
#   scripts/release.sh 0.6.0 --confirmed          # 发一个具体版本
#
# 作者 2026-12-09 定：**默认 patch**。小改动别去动中间的版本号，
# minor 留给「用户能明显感觉到多了一个能力」的版本。
#
# 作者 2026-12-10 再次收窄（因为我一天里连升了两次 minor）：
#   「绝大部分改动优化都只改第三位，持续更就可以了；中间第二位数字
#     尽量谨慎一点，比较大的改动才更。」
# 所以 minor / major 现在必须显式带 --confirmed 才放行——防止我下次
# 又自己主观判断「这个算大改动」就升了中位号。
#
# 发之前必须先在 CHANGELOG.md 里写好 `## [x.y.z] — 日期` 那一节——
# 版本说明是给人看的，不该由脚本从 commit message 拼出来。
#
# 为什么不用 `pnpm tauri build` 自带的 dmg 打包：Tauri 的 bundle_dmg.sh 里用
# AppleScript 摆窗口布局，项目路径一旦含空格或中文就会失败（历史原因：
# 项目原来放在 "Desktop/紫竹林 AIOS/Agent Project/" 下，每次都炸）。
# 2026-12-10 项目已迁到 ~/Fuyao/workspace/Cathaya，路径干净了，理论上现在
# 自带打包也能用；但 hdiutil 这条更可控（不受 AppleScript 权限影响），继续用。
# 代价是没有背景图和「拖到这里」的箭头。

set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$PWD"

red()   { printf '\033[31m%s\033[0m\n' "$*"; }
green() { printf '\033[32m%s\033[0m\n' "$*"; }
blue()  { printf '\033[34m%s\033[0m\n' "$*"; }

# ---------- 1. 解析版本号 ----------
CURRENT=$(python3 -c "import json;print(json.load(open('package.json'))['version'])")

# 防呆：minor / major 是结构性的，不能顺手升
if [ "${1:-}" = "minor" ] || [ "${1:-}" = "major" ]; then
  if [ "${2:-}" != "--confirmed" ]; then
    red "⛔ 拒绝升 ${1}：中间那位数字要谨慎。"
    echo
    echo "   默认请用 patch（第三位递增），绝大多数改动都该这么发："
    echo "     scripts/release.sh patch"
    echo
    echo "   确实是大改动、想升 ${1} 的话，显式确认："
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
    red "用法：scripts/release.sh <x.y.z | patch | minor | major>"
    exit 1
    ;;
esac

blue "版本：$CURRENT → $NEW"

# ---------- 2. 前置检查 ----------
if ! grep -q "^## \[$NEW\]" CHANGELOG.md; then
  red "CHANGELOG.md 里没有「## [$NEW]」这一节。先写好版本说明再发。"
  exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
  red "工作区有未提交的改动。先提交（或 stash）再发版："
  git status --short
  exit 1
fi

# ---------- 3. 同步三处版本号 ----------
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

# Cargo.lock 里本包的版本也要跟上，否则 cargo 会认为 lock 过期
p = pathlib.Path("src-tauri/Cargo.lock")
if p.exists():
    s = p.read_text(encoding="utf-8")
    s = re.sub(r'(?m)^(name = "cathaya"\nversion = ")[^"]+(")', rf"\g<1>{new}\g<2>", s, count=1)
    p.write_text(s, encoding="utf-8")
print("版本号已同步：package.json / tauri.conf.json / Cargo.toml / Cargo.lock")
PY

# ---------- 4. 提交 + tag ----------
git add package.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock CHANGELOG.md
git commit -q -m "chore(release): v$NEW"
git tag -a "v$NEW" -m "v$NEW"
green "已提交并打 tag：v$NEW"

# ---------- 5. 构建 ----------
blue "构建中（约 1-2 分钟）…"
PATH="$HOME/.cargo/bin:$PATH" pnpm tauri build 2>&1 | grep -E "Finished|error\[" || true

APP="src-tauri/target/release/bundle/macos/Cathaya.app"
[ -d "$APP" ] || { red "构建产物不存在：$APP"; exit 1; }

# ---------- 6. 打 dmg ----------
DMG="src-tauri/target/release/bundle/dmg/Cathaya_${NEW}_aarch64.dmg"
rm -f "$DMG"
hdiutil create -volname "Cathaya" -srcfolder "$APP" -format UDZO "$DMG" >/dev/null
green "dmg：$DMG ($(du -h "$DMG" | cut -f1))"

# ---------- 7. 发 Release ----------
NOTES=$(mktemp)
python3 - "$NEW" > "$NOTES" <<'PY'
import re, sys
new = sys.argv[1]
s = open("CHANGELOG.md", encoding="utf-8").read()
m = re.search(rf"^## \[{re.escape(new)}\].*?$(.*?)(?=^## \[|\Z)", s, re.M | re.S)
print((m.group(1).strip() if m else "见 CHANGELOG.md"))
PY

export GH_TOKEN=$(cat "$HOME/.config/secrets/github_token")
git push origin main
git push origin "v$NEW"
gh release create "v$NEW" \
  --title "v$NEW" \
  --notes-file "$NOTES" \
  "$DMG#Cathaya ${NEW}（Apple Silicon）"
rm -f "$NOTES"

green "✓ 发布完成：https://github.com/fuyaoai/Cathaya/releases/tag/v$NEW"
