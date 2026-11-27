#!/usr/bin/env bash
# Build the two installable zips into download/.
#   hive-claude-code.zip -> unzip into ~/.claude/skills/
#   hive-claude-app.zip  -> upload as a skill in the Claude app
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; OUT="$ROOT/download"; TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
rm -rf "$OUT"; mkdir -p "$OUT"
cp -r "$ROOT/skills/hive" "$TMP/hive" && (cd "$TMP" && zip -qr "$OUT/hive-claude-code.zip" hive) && rm -rf "$TMP/hive"
cp -r "$ROOT/skills/hive-app" "$TMP/hive" && (cd "$TMP" && zip -qr "$OUT/hive-claude-app.zip" hive)
ls -la "$OUT"
