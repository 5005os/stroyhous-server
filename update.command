#!/bin/zsh
# StroyHous: скачать новую версию сервера с GitHub и перезапустить его.
# Файл лежит в папке рядом с «2. Запустить.command» (на Mac mini — «Ara 001»).
# Старые файлы сохраняются в «код/резерв-ДАТА». Если новый сервер не запустится,
# старый возвращается сам.
D="$(cd "$(dirname "$0")" && pwd)"
SELF="$D/${0:t}"
S="$D/код/stroyhous-server"
REF="${REF:-main}"
RAW="${RAW:-https://raw.githubusercontent.com/5005os}"
FILES=(server.js tgbot.js catalog-core.js gigachat.js llm-local.js ai.js package.json)
[ -x /opt/homebrew/bin/brew ] && eval "$(/opt/homebrew/bin/brew shellenv)"
[ -x /usr/local/bin/brew ] && eval "$(/usr/local/bin/brew shellenv)"
bye() { echo "$1"; [ -z "$NO_WAIT" ] && { echo "Нажмите Enter, чтобы закрыть"; read; }; exit ${2:-1}; }

[ -f "$S/.env" ] || bye "✖ Не нашёл $S/.env — положите этот файл в папку рядом с «2. Запустить.command»"
P=$(grep '^PORT=' "$S/.env" | cut -d= -f2 | tr -dc '0-9'); P=${P:-3000}

echo "▶ Скачиваю новую версию сервера"
T=$(mktemp -d)
for f in $FILES; do
  curl -fsSL --retry 2 -m 60 "$RAW/stroyhous-server/$REF/$f" -o "$T/$f" \
    || { rm -rf "$T"; bye "✖ Не скачался $f. Проверьте интернет и запустите ещё раз. Сервер не тронут"; }
done
for f in server.js tgbot.js catalog-core.js gigachat.js llm-local.js ai.js; do
  node --check "$T/$f" 2>/dev/null || { rm -rf "$T"; bye "✖ Файл $f скачался с ошибкой. Сервер не тронут"; }
done

R="$D/код/резерв-$(date +%Y%m%d-%H%M%S)"; mkdir -p "$R"
for f in $FILES; do [ -f "$S/$f" ] && cp "$S/$f" "$R/"; done
cmp -s "$T/package.json" "$S/package.json"; NEWDEPS=$?
cp "$T"/* "$S/"; rm -rf "$T"

cd "$S"
[ -n "$(tail -c1 .env)" ] && echo >> .env
grep -q '^TG_API_IP=' .env || echo 'TG_API_IP=149.154.167.220' >> .env
if [ $NEWDEPS != 0 ]; then
  echo "▶ Ставлю модули"
  npm install --omit=dev --no-audit --no-fund >/dev/null 2>&1 || echo "✖ Модули не поставились"
fi

# копии магазина и админки для http://localhost:8080 и :8081 (если не скачаются — не страшно)
site() {
  local repo=$1; shift; [ -d "$D/код/$repo" ] || return
  for f in "$@"; do
    curl -fsSL -m 60 "$RAW/$repo/main/$f" -o "$D/код/$repo/$f.new" \
      && mv "$D/код/$repo/$f.new" "$D/код/$repo/$f" || rm -f "$D/код/$repo/$f.new"
  done
}
site StroyHous.ru index.html catalog-core.js logo.svg apple-touch-icon.png
site SellerStroyHous.ru catalog-core.js index.html logo.svg apple-touch-icon.png

run() {
  NO_OPEN=1 zsh "$D/2. Запустить.command" >/dev/null 2>&1
  for i in {1..30}; do
    [ "$(curl -s -o /dev/null -m 5 -w '%{http_code}' "localhost:$P/api/catalog")" = 200 ] && return 0
    sleep 1
  done
  return 1
}

echo "▶ Перезапускаю сервер"
if run; then
  sleep 3
  N=$(curl -s -m 20 "localhost:$P/api/catalog" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).length)}catch(e){console.log("?")}})')
  echo "Товаров в каталоге: $N"
  grep -a "Telegram" "$D/логи/server.log" | tail -1
  grep -a "ИИ-помощник" "$D/логи/server.log" | tail -1
  # «Настроить ИИ» — подключение ИИ-помощника в чате (ключ GigaChat)
  if curl -fsSL -m 60 "$RAW/stroyhous-server/$REF/setup-ai.command" -o "$D/Настроить ИИ.command.new" 2>/dev/null \
     && head -1 "$D/Настроить ИИ.command.new" | grep -q '^#!/bin/zsh' && zsh -n "$D/Настроить ИИ.command.new" 2>/dev/null; then
    chmod +x "$D/Настроить ИИ.command.new"; mv "$D/Настроить ИИ.command.new" "$D/Настроить ИИ.command"
  else rm -f "$D/Настроить ИИ.command.new"; fi
  grep -qE '^(GIGACHAT_AUTH_KEY|LOCAL_LLM_MODEL)=.' "$S/.env" || echo "🤖 Чтобы ИИ-помощник отвечал клиентам в чате, откройте «Настроить ИИ» в этой папке"
  # обновляю и этот файл — чтобы в следующий раз он знал про новые файлы
  if curl -fsSL -m 60 "$RAW/stroyhous-server/$REF/update.command" -o "$SELF.new" 2>/dev/null \
     && head -1 "$SELF.new" | grep -q '^#!/bin/zsh' && zsh -n "$SELF.new" 2>/dev/null; then
    chmod +x "$SELF.new"; mv "$SELF.new" "$SELF"
  else rm -f "$SELF.new"; fi
  bye "✔ Сервер обновлён и работает" 0
fi

echo "✖ Новый сервер не запустился:"; tail -5 "$D/логи/server.log"
echo "▶ Возвращаю старую версию"
cp "$R"/* "$S/"
run && bye "Старая версия снова работает. Пришлите эти строки" || bye "✖ Сервер не запускается. Пришлите эти строки"
