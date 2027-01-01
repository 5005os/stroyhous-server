#!/bin/zsh
# StroyHous: подключить ИИ-помощника в чате (GigaChat от Сбера).
# На Mac mini этот файл лежит в папке «Ara 001» и называется «Настроить ИИ».
# Ключ вводится скрыто, проверяется у Сбера и хранится только в .env на этом Mac.
D="$(cd "$(dirname "$0")" && pwd)"
S="$D/код/stroyhous-server"
[ -x /opt/homebrew/bin/brew ] && eval "$(/opt/homebrew/bin/brew shellenv)"
[ -x /usr/local/bin/brew ] && eval "$(/usr/local/bin/brew shellenv)"
bye() { echo "$1"; [ -z "$NO_WAIT" ] && { echo "Нажмите Enter, чтобы закрыть"; read; }; exit ${2:-1}; }

[ -f "$S/.env" ] || bye "✖ Не нашёл $S/.env — этот файл должен лежать рядом с «2. Запустить.command»"
[ -f "$S/gigachat.js" ] || bye "✖ Сначала обновите сервер («Обновить сервер»), потом откройте этот файл снова"
command -v node >/dev/null || bye "✖ Не найден Node.js — сначала запустите «1. Установить.command»"
P=$(grep '^PORT=' "$S/.env" | cut -d= -f2 | tr -dc '0-9'); P=${P:-3000}

echo "ИИ-помощник StroyHous — подключение GigaChat"
echo
echo "Вставьте ключ авторизации GigaChat (Authorization Key) и нажмите Enter."
echo "При вставке ключ не виден на экране — так и задумано."
echo "Чтобы отключить ИИ совсем, введите слово: выключить"
read -rs "KEY?Ключ: "; echo
KEY=$(printf '%s' "$KEY" | tr -d ' \r\n\t')
KEY=${KEY#Basic}
[ -n "$KEY" ] || bye "✖ Ключ пустой — ничего не изменил"

# убрать старые строки GIGACHAT_* и дописать новые
setenv() {
  cd "$S" || exit 1
  [ -n "$(tail -c1 .env)" ] && echo >> .env
  { grep -v -E '^GIGACHAT_(AUTH_KEY|SCOPE|DIRECT)=' .env || true; } > .env.tmp && mv .env.tmp .env
  [ -n "$1" ] && printf '%s\n' "$@" >> .env
  chmod 600 .env
}
restart() {
  echo "▶ Перезапускаю сервер"
  NO_OPEN=1 zsh "$D/2. Запустить.command" >/dev/null 2>&1
  for i in {1..30}; do
    [ "$(curl -s -o /dev/null -m 5 -w '%{http_code}' "localhost:$P/api/catalog")" = 200 ] && return 0
    sleep 1
  done
  return 1
}

if [ "$KEY" = "выключить" ]; then
  setenv
  restart && bye "✔ ИИ-помощник отключён: ключ удалён с этого Mac" 0
  bye "✖ Сервер не запустился — пришлите последние строки из «логи/server.log»"
fi

echo "▶ Проверяю ключ у Сбера"
OUT=$(printf '%s' "$KEY" | node "$S/gigachat.js" check) \
  || bye "Проверьте, что скопировали ключ целиком (Authorization Key в личном кабинете GigaChat), и откройте этот файл ещё раз. Ничего не изменил"
SCOPE=$(printf '%s\n' "$OUT" | grep '^SCOPE=' | cut -d= -f2)
MODEL=$(printf '%s\n' "$OUT" | grep '^MODEL=' | cut -d= -f2)
DIRECT=$(printf '%s\n' "$OUT" | grep '^DIRECT=' | cut -d= -f2)
[ -n "$SCOPE" ] || bye "✖ Не понял ответ проверки. Ничего не изменил"

NEWENV=("GIGACHAT_AUTH_KEY=$KEY" "GIGACHAT_SCOPE=$SCOPE")
[ "$DIRECT" = 1 ] && NEWENV+=("GIGACHAT_DIRECT=1")
setenv "${NEWENV[@]}"
restart || bye "✖ Сервер не запустился — пришлите последние строки из «логи/server.log»"
sleep 2
grep -a "ИИ-помощник" "$D/логи/server.log" | tail -1
bye "✔ Готово: ИИ-помощник подключён (модель $MODEL). Включать и выключать его можно в админке → Чаты" 0
