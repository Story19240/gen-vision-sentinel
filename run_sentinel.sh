#!/usr/bin/env bash
set -u

ROOT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
cd "$ROOT_DIR" || exit 1
mkdir -p logs

declare -A service_pid=()
running=1

start_service() {
    local name=$1
    shift
    printf '[sentinel] starting %s\n' "$name"
    "$@" >>"logs/${name}.log" 2>&1 &
    service_pid[$name]=$!
}

stop_services() {
    trap - EXIT INT TERM HUP
    running=0
    for name in spark water gateway; do
        local pid=${service_pid[$name]:-}
        if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
            kill -TERM "$pid" 2>/dev/null || true
        fi
    done
    for name in spark water gateway; do
        local pid=${service_pid[$name]:-}
        if [[ -n "$pid" ]]; then
            wait "$pid" 2>/dev/null || true
        fi
    done
}

trap stop_services EXIT INT TERM HUP

while ((running)); do
    if [[ -z "${service_pid[spark]:-}" ]] || ! kill -0 "${service_pid[spark]}" 2>/dev/null; then
        start_service spark bash spark/src/run_spark.sh
    fi
    if [[ -z "${service_pid[water]:-}" ]] || ! kill -0 "${service_pid[water]}" 2>/dev/null; then
        start_service water bash water/src/test/run_analyzer.sh
    fi
    if [[ -z "${service_pid[gateway]:-}" ]] || ! kill -0 "${service_pid[gateway]}" 2>/dev/null; then
        start_service gateway python3 sentinel_gateway.py
    fi
    sleep 1
done
