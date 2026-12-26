#!/usr/bin/env bash
# Виконується в контейнері check (див. docker-run.sh). Репозиторій змонтовано в /src лише для читання, працюємо з копією в /app:
# збірки (functions/dist, web/dist) не потрапляють на хост і паралельні прогони не псують одне одного.
set -euo pipefail

KIND="$1"
# Локальні env-файли не копіюємо: перевірки мають іти зі значеннями емулятора, а не з тим, що лежить у розробника.
tar -C /src --exclude=node_modules --exclude=./.git --exclude=./.shots --exclude=dist \
  --exclude='.env.local' --exclude='.env.*.local' --exclude='.secret.local' -cf - . | tar -C /app -xf -
cd /app

step() {
  local name="$1" t=$SECONDS code=0
  shift
  echo "▶ $name"
  "$@" || code=$?
  if [ "$code" -ne 0 ]; then echo "✘ $name: код $code, $((SECONDS - t)) с" >&2; exit "$code"; fi
  echo "✔ $name: $((SECONDS - t)) с"
}

WANT="$(sha256sum package-lock.json | cut -d' ' -f1)-${ZBYRAIKA_IMAGE_TAG:-local}"
STAMP=node_modules/.zbyraika-lock
if [ "$KIND" = deps ]; then
  rm -f "$STAMP"
  step "npm ci" npm ci --no-audit --no-fund
  echo "$WANT" > "$STAMP"
  exit 0
fi
[ "$(cat "$STAMP" 2>/dev/null)" = "$WANT" ] || exit 11

# Значення емулятора для тестів і збірки web та одноразовий ключ шифрування для функцій.
emulator_env() {
  cp web/.env.example web/.env.local
  (umask 077; printf 'TOKEN_ENC_KEY=%s\n' "$(node -p "require('crypto').randomBytes(32).toString('base64')")" > functions/.secret.local)
}

case "$KIND" in
  unit)
    emulator_env # тести web ініціалізують Firebase SDK, без ключа він кидає auth/invalid-api-key
    step "typecheck" npm run typecheck
    step "модульні тести" npm test
    step "збірка functions і web" npm run build
    ;;
  emu) step "правила й сервісні тести на емуляторі" npm run test:rules ;;
  smoke) emulator_env; step "smoke на емуляторах" npm run smoke ;;
  ui) emulator_env; step "сценарій UI в Chromium" npm run shots ;;
esac
