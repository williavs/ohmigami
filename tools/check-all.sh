#!/usr/bin/env bash
# Runs every test sequentially (one at a time, nice -n 10 to respect 18 GB RAM),
# then builds and runs three 60 s hammer checks (390, 744, 1456).
# Prints one line per test; exits non-zero if any step fails.
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

LOGDIR="$(mktemp -d "${TMPDIR:-/tmp}/wire-check.XXXXXX")"
SRV_PID=""
cleanup() {
  if [ -n "$SRV_PID" ]; then
    kill "$SRV_PID" 2>/dev/null || true
    wait "$SRV_PID" 2>/dev/null || true
  fi
  rm -rf "$LOGDIR"
}
trap cleanup EXIT INT TERM HUP

FAILED=0
FAIL_LOGS=()

run_one() {
  local label="$1"
  shift
  # Three tests need files that only exist in the author's own copy.
  case "$1 $2" in "node test/"*) [ -f "$2" ] || { echo "SKIP $label (not in this copy)"; return; } ;; esac
  local safe
  safe="$(printf '%s' "$label" | tr ' /:' '___')"
  local log="$LOGDIR/$safe.log"
  local t0 t1 dur rc tail_line
  t0="$(date +%s)"
  nice -n 10 "$@" >"$log" 2>&1
  rc=$?
  t1="$(date +%s)"
  dur=$((t1 - t0))
  if [ "$rc" -eq 0 ]; then
    printf 'PASS %-28s (%ss)\n' "$label" "$dur"
  else
    tail_line="$(tail -n 1 "$log" | tr '\r\n' ' ' | cut -c1-120)"
    printf 'FAIL %-28s (%ss) -- %s\n' "$label" "$dur" "$tail_line"
    FAILED=$((FAILED + 1))
    FAIL_LOGS+=("$log")
  fi
  return "$rc"
}

# Run every unit/integration test sequentially, one at a time.
run_one "tsc --noEmit"                 npx tsc --noEmit
run_one "test/calm.ts"                 node test/calm.ts
run_one "test/speed.ts"                node test/speed.ts
run_one "test/glide.ts"                node test/glide.ts
run_one "test/danger.ts"               node test/danger.ts
run_one "test/hud.ts"                  node test/hud.ts
run_one "test/turn-on.ts"              node test/turn-on.ts
run_one "test/wire-colour.ts"          node test/wire-colour.ts
run_one "test/guide-order.ts"          node test/guide-order.ts
run_one "test/again.ts"                node test/again.ts
run_one "test/mounted-clearance.ts"    node test/mounted-clearance.ts
run_one "test/drawn-clear.ts still 1/3" node test/drawn-clear.ts still 1/3
run_one "test/drawn-clear.ts still 2/3" node test/drawn-clear.ts still 2/3
run_one "test/drawn-clear.ts still 3/3" node test/drawn-clear.ts still 3/3
run_one "test/drawn-clear.ts moving 1/3" node test/drawn-clear.ts moving 1/3
run_one "test/drawn-clear.ts moving 2/3" node test/drawn-clear.ts moving 2/3
run_one "test/drawn-clear.ts moving 3/3" node test/drawn-clear.ts moving 3/3
run_one "test/guide-facts.ts"          node test/guide-facts.ts
run_one "test/guide-plain.ts"          node test/guide-plain.ts
run_one "test/page-parts.ts"          node test/page-parts.ts
run_one "test/worker-build.ts"         node test/worker-build.ts
run_one "test/pressure-regressions.ts" node test/pressure-regressions.ts
run_one "test/extra_and_drag.ts"       node test/extra_and_drag.ts
run_one "test/parity.ts"               node test/parity.ts
run_one "test/lib.ts"                  node test/lib.ts
run_one "test/shelf.ts"                node test/shelf.ts
run_one "test/strength.ts"             node test/strength.ts
run_one "test/generate.ts"             node test/generate.ts
run_one "test/guide.ts"                node test/guide.ts
run_one "test/guide-labels.ts"         node test/guide-labels.ts
run_one "test/guide-moving.ts"         node test/guide-moving.ts
run_one "test/complete.ts"             node test/complete.ts
run_one "test/keep-apart.ts"           node test/keep-apart.ts
run_one "test/quick-add.ts"            node test/quick-add.ts
run_one "test/draw.ts"                 node test/draw.ts
run_one "test/fix.ts"                  node test/fix.ts
run_one "test/fix-moving.ts"           node test/fix-moving.ts
[ -f test/shorts.ts ] && run_one "test/shorts.ts" node test/shorts.ts
run_one "test/together.ts"             node test/together.ts
run_one "test/steady.ts"               node test/steady.ts
run_one "test/power.ts"                node test/power.ts
run_one "test/loose-wires.ts"          node test/loose-wires.ts
run_one "test/tackjoint.ts"            node test/tackjoint.ts
run_one "test/moving.ts"               node test/moving.ts
[ -f test/carousel-build.ts ] && run_one "test/carousel-build.ts" node test/carousel-build.ts
run_one "test/carousel-bird.ts 1/2"    node test/carousel-bird.ts 1/2
run_one "test/carousel-bird.ts 2/2"    node test/carousel-bird.ts 2/2
run_one "test/radar-rocket.ts 1/2"     node test/radar-rocket.ts 1/2
run_one "test/radar-rocket.ts 2/2"     node test/radar-rocket.ts 2/2
run_one "test/usable.ts 1/2"           node test/usable.ts 1/2
run_one "test/usable.ts 2/2"           node test/usable.ts 2/2
run_one "test/kinetic.ts 1/4"          node test/kinetic.ts 1/4
run_one "test/kinetic.ts 2/4"          node test/kinetic.ts 2/4
run_one "test/kinetic.ts 3/4"          node test/kinetic.ts 3/4
run_one "test/kinetic.ts 4/4"          node test/kinetic.ts 4/4
run_one "test/styles.ts 1/4"           node test/styles.ts 1/4
run_one "test/styles.ts 2/4"           node test/styles.ts 2/4
run_one "test/styles.ts 3/4"           node test/styles.ts 3/4
run_one "test/styles.ts 4/4"           node test/styles.ts 4/4
run_one "test/wiring.ts 1/4"           node test/wiring.ts 1/4
run_one "test/wiring.ts 2/4"           node test/wiring.ts 2/4
run_one "test/wiring.ts 3/4"           node test/wiring.ts 3/4
run_one "test/wiring.ts 4/4"           node test/wiring.ts 4/4
run_one "test/make.ts 1/3"             node test/make.ts 1/3
run_one "test/make.ts 2/3"             node test/make.ts 2/3
run_one "test/make.ts 3/3"             node test/make.ts 3/3

for shard in $(seq 1 16); do
  run_one "test/fuzz.ts ${shard}/16" node test/fuzz.ts "${shard}/16"
done

# Build once.
if run_one "build" npm run build; then
  # Serve dist/ on a free 127.0.0.1 port and run three 60 s hammers sequentially (one browser at a time).
  PORT="$(node -e "import('node:net').then(({createServer})=>{const s=createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close();});})")"
  npx vite preview --host 127.0.0.1 --port "$PORT" --strictPort >"$LOGDIR/preview.log" 2>&1 &
  SRV_PID=$!
  for _ in $(seq 1 40); do
    curl -sf "http://127.0.0.1:$PORT/" >/dev/null 2>&1 && break
    sleep 0.25
  done

  for spec in "1 390 844" "2 744 1024" "3 1456 812"; do
    read -r seed w h <<<"$spec"
    run_one "hammer ${w}x${h} (seed ${seed})" node tools/hammer.mjs "http://127.0.0.1:$PORT" "$seed" 60 "$w" "$h"
  done

  kill "$SRV_PID" 2>/dev/null || true
  wait "$SRV_PID" 2>/dev/null || true
  SRV_PID=""
fi

if [ "$FAILED" -gt 0 ]; then
  printf '\ncheck-all: %d failure(s)\n' "$FAILED"
  for log in "${FAIL_LOGS[@]}"; do
    printf '\n--- %s ---\n' "$(basename "$log")"
    tail -n 30 "$log"
  done
  exit 1
fi

printf 'check-all: all passed\n'
