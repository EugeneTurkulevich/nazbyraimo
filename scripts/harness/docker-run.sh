#!/usr/bin/env bash
# Запускач контейнера перевірок для harness (.claude/harness.json). Напряму не викликати: h-run check-unit тощо.
#   deps    залежності за package-lock.json у томи (крок setup, єдине місце, де вони ставляться)
#   unit | emu | smoke | ui    див. scripts/harness/in-container.sh
# Черги, таймаутів і кешу тут нема: їх веде h-run. Bash 3.2 (macOS).
set -uo pipefail
cd "$(dirname "$0")/../.."

KIND="${1:-}"
case "$KIND" in
  deps|unit|emu|smoke|ui) ;;
  *) echo "Невідомий вид «$KIND»: є deps | unit | emu | smoke | ui." >&2; exit 2 ;;
esac

locked() { node -p "require('./package-lock.json').packages['node_modules/$1'].version"; }
FIREBASE_TOOLS_VERSION="$(locked firebase-tools)" || exit 1
PLAYWRIGHT_VERSION="$(locked playwright-core)" || exit 1
ZBYRAIKA_IMAGE_TAG="$(git hash-object Dockerfile.check | cut -c1-12)-fb${FIREBASE_TOOLS_VERSION}-pw${PLAYWRIGHT_VERSION}"
export FIREBASE_TOOLS_VERSION PLAYWRIGHT_VERSION ZBYRAIKA_IMAGE_TAG
mkdir -p .shots

if ! docker image inspect "zbyraika-check:$ZBYRAIKA_IMAGE_TAG" >/dev/null 2>&1; then
  echo "Образ zbyraika-check:$ZBYRAIKA_IMAGE_TAG ще не зібрано: збираю."
  docker compose --profile check build check || exit 1
fi

NAME="zbyraika-$KIND-$$"
LABEL=()
[ -z "${HARNESS_RUN_ID:-}" ] || LABEL=(--label "h.run=${HARNESS_RUN_ID}")
CODEFILE="$(mktemp)"
cleanup() { docker kill "$NAME" >/dev/null 2>&1; rm -f "$CODEFILE"; }
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
trap 'exit 129' HUP

# Рядки «▶ крок» з контейнера показуємо в h-status через h-step.
steps() {
  local line
  while IFS= read -r line; do
    printf '%s\n' "$line"
    case "$line" in "▶ "*) command -v h-step >/dev/null 2>&1 && h-step "${line#▶ }" </dev/null ;; esac
  done
}

# У фоні + wait: інакше сигнал від h-run обробився б лише після завершення контейнера.
{
  docker compose --profile check run --rm -T --no-deps --name "$NAME" ${LABEL[@]+"${LABEL[@]}"} \
    check bash /src/scripts/harness/in-container.sh "$KIND" </dev/null
  echo $? > "$CODEFILE"
} 2>&1 | steps &
wait $!
CODE="$(cat "$CODEFILE")"
[ "$CODE" != 11 ] || echo "Залежності не відповідають package-lock.json: h-run --setup-again ${HARNESS_COMMAND:-check-unit}" >&2
exit "${CODE:-1}"
