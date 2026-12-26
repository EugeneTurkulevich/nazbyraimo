#!/usr/bin/env bash
# Повний гейт (h-run check-all): усі перевірки паралельно, кожна бере своє місце й кеш «зелено» через h-run.
# Чекаємо всі, навіть коли одна впала: за один прогін видно всі збої.
set -uo pipefail
pids=()
names=(check-unit check-emu check-smoke check-ui)
trap 'kill "${pids[@]}" 2>/dev/null; wait; exit 143' TERM INT HUP
for name in "${names[@]}"; do h-run "$name" & pids+=("$!"); done
code=0
for i in "${!names[@]}"; do
  c=0
  wait "${pids[$i]}" || c=$?
  echo "${names[$i]}: код $c"
  [ "$c" -eq 0 ] || code=$c
done
exit "$code"
