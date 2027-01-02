#!/bin/zsh
# StroyHous: «Настроить ИИ» — ИИ-помощник в чате на своей модели, прямо на этом Mac. Бесплатно.
# Ставит Ollama (программа для своих моделей), скачивает открытую модель Qwen (~5 ГБ),
# проверяет, что она умеет искать товары, и включает помощника. Переписка никуда не уходит.
D="$(cd "$(dirname "$0")" && pwd)"
S="$D/код/stroyhous-server"
[ -x /opt/homebrew/bin/brew ] && eval "$(/opt/homebrew/bin/brew shellenv)"
[ -x /usr/local/bin/brew ] && eval "$(/usr/local/bin/brew shellenv)"
bye() { echo "$1"; [ -z "$NO_WAIT" ] && { echo "Нажмите Enter, чтобы закрыть"; read; }; exit ${2:-1}; }

[ -f "$S/.env" ] || bye "✖ Не нашёл $S/.env — этот файл должен лежать рядом с «2. Запустить.command»"
[ -f "$S/llm-local.js" ] || bye "✖ Сначала обновите сервер («Обновить сервер»), потом откройте этот файл снова"
command -v node >/dev/null || bye "✖ Не найден Node.js — сначала запустите «1. Установить.command»"
P=$(grep '^PORT=' "$S/.env" | cut -d= -f2 | tr -dc '0-9'); P=${P:-3000}
URL=${LOCAL_LLM_URL:-http://127.0.0.1:11434}

echo "ИИ-помощник StroyHous — своя модель на этом Mac (бесплатно)"
echo
[ "$(uname -m)" = arm64 ] || bye "✖ Нужен Mac на процессоре Apple (M1 и новее)"
RAM=$(( $(sysctl -n hw.memsize) / 1073741824 ))
FREE=$(df -g "$HOME" | awk 'NR==2{print $4}')
if [ -n "$LOCAL_LLM_MODEL" ]; then MODEL=$LOCAL_LLM_MODEL; SIZE=6
elif [ "$RAM" -ge 12 ]; then MODEL=qwen2.5:7b; SIZE=5
else MODEL=qwen3:4b; SIZE=3; echo "⚠️ Памяти всего ${RAM} ГБ — ставлю модель поменьше, она отвечает проще"; fi
echo "Память: ${RAM} ГБ · свободно на диске: ${FREE} ГБ · модель: $MODEL (≈${SIZE} ГБ)"
[ "$FREE" -ge $((SIZE + 3)) ] || bye "✖ Мало места на диске: нужно хотя бы $((SIZE + 3)) ГБ свободных"

up() { [ "$(curl -s -m 3 -o /dev/null -w '%{http_code}' "$URL/api/version")" = 200 ]; }
if ! up; then
  if ! command -v ollama >/dev/null; then
    command -v brew >/dev/null || bye "✖ Не найден Homebrew — сначала запустите «1. Установить.command»"
    echo "▶ Ставлю Ollama"
    brew install ollama || bye "✖ Ollama не установилась — пришлите, что написано выше"
  fi
  echo "▶ Запускаю Ollama (будет включаться сама после перезагрузки)"
  if brew list --formula ollama >/dev/null 2>&1; then brew services start ollama >/dev/null 2>&1
  else open -a Ollama 2>/dev/null || { nohup ollama serve >/dev/null 2>&1 & }; fi
  for i in {1..40}; do up && break; sleep 1; done
  up || bye "✖ Ollama не запустилась — перезагрузите Mac и откройте этот файл ещё раз"
fi

echo "▶ Скачиваю модель $MODEL — обычно 5–15 минут, прогресс ниже"
ollama pull "$MODEL" || bye "✖ Модель не скачалась — проверьте интернет и откройте этот файл ещё раз (докачает с места остановки)"

echo "▶ Проверяю модель: ищет ли товар и называет ли цену (первый раз — до пары минут)"
OUT=$(LOCAL_LLM_URL="$URL" LOCAL_LLM_KEEP_ALIVE=24h node "$S/llm-local.js" check "$MODEL") \
  || bye "Модель не прошла проверку — пришлите, что написано выше. Ничего не изменил"

cd "$S" || exit 1
[ -n "$(tail -c1 .env)" ] && echo >> .env
{ grep -v -E '^(AI_PROVIDER|LOCAL_LLM_MODEL|LOCAL_LLM_URL)=' .env || true; } > .env.tmp && mv .env.tmp .env
printf '%s\n' "AI_PROVIDER=local" "LOCAL_LLM_MODEL=$MODEL" >> .env
[ "$URL" != "http://127.0.0.1:11434" ] && echo "LOCAL_LLM_URL=$URL" >> .env
chmod 600 .env

echo "▶ Перезапускаю сервер"
NO_OPEN=1 zsh "$D/2. Запустить.command" >/dev/null 2>&1
ok=""
for i in {1..30}; do
  [ "$(curl -s -o /dev/null -m 5 -w '%{http_code}' "localhost:$P/api/catalog")" = 200 ] && { ok=1; break; }
  sleep 1
done
[ -n "$ok" ] || bye "✖ Сервер не запустился — пришлите последние строки из «логи/server.log»"
sleep 2
grep -a "ИИ-помощник" "$D/логи/server.log" | tail -1
bye "✔ Готово: ИИ-помощник отвечает клиентам в чате (модель $MODEL). Включать и выключать — в админке → Чаты" 0
