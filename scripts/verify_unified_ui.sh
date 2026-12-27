#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT_DIR=$(cd "$SCRIPT_DIR/.." && pwd)
cd "$ROOT_DIR"

TMP_DIR=$(mktemp -d)
cleanup() {
    rm -rf "$TMP_DIR"
}
trap cleanup EXIT

echo "[1/6] shell and Python syntax"
bash -n run_sentinel.sh spark/src/run_spark.sh water/src/test/run_analyzer.sh scripts/verify_unified_ui.sh
python3 -c 'from pathlib import Path; compile(Path("sentinel_gateway.py").read_text(encoding="utf-8"), "sentinel_gateway.py", "exec")'

echo "[2/6] browser JavaScript syntax"
node --check web/assets/overview.js
node --check web/assets/monitor.js
node --check web/assets/admin-spark.js
node --check web/assets/admin-water.js
node --check scripts/browser_verify.mjs

echo "[3/6] water event latch"
g++ -std=c++14 water/src/test/water_event_latch_test.cpp -o "$TMP_DIR/water_event_latch_test"
"$TMP_DIR/water_event_latch_test"
grep -Eq 'p\.event_latch\.confirm_alarm\(\)' water/src/test/water_flow_analyzer.cpp
grep -Eq 'record_event_locked\(' water/src/test/water_flow_analyzer.cpp

echo "[4/6] hardcoded workspace path scan"
WORKSPACE_DATA_PATTERN="/$(printf '%s' 'data')/"
HOME_PATH_PATTERN="/$(printf '%s' 'home')/"
WINDOWS_DRIVE_PATTERN='[A-Za-z]:\\'
if grep -RInE \
    --binary-files=without-match \
    --exclude='ORDER*.md' \
    --exclude='*.mp4' --exclude='*.jpg' --exclude='*.png' --exclude='*.pyc' \
    --exclude-dir='.git' \
    -- "$WORKSPACE_DATA_PATTERN|$HOME_PATH_PATTERN|$WINDOWS_DRIVE_PATTERN" .; then
    echo "hardcoded absolute path found" >&2
    exit 1
fi

echo "[5/6] executable entry files"
test -x run_sentinel.sh
test -x sentinel_gateway.py
test -x water/src/test/run_analyzer.sh

echo "[6/6] headless browser UI checks"
node scripts/browser_verify.mjs

echo "UNIFIED_UI_VERIFY_PASS"
