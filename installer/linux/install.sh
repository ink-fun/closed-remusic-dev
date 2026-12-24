#!/bin/sh
# ReMusic — установщик для Linux x64.
# Скачивает с GitHub среду выполнения Electron от castlabs (с модулем защиты
# звука Widevine — он нужен для полных треков Spotify; если её скачать не
# удалось — официальный Electron), проверяет контрольную сумму SHA-256 и
# устанавливает приложение для текущего пользователя (root не нужен):
#   приложение  ~/.local/share/yandex-remusic
#   команда     ~/.local/bin/yandex-remusic
#   ярлык       ~/.local/share/applications/yandex-remusic.desktop
#
# Переменные окружения (необязательные):
#   YRM_ELECTRON_ZIP=путь   использовать заранее скачанный zip среды Electron (castlabs или официальный)
#   YRM_INSTALL_DIR=папка   другая папка установки
#   YRM_BIN_DIR=папка       куда положить команду yandex-remusic
set -eu

APP_NAME='ReMusic'
APP_ID='yandex-remusic'
APP_VERSION='__APP_VERSION__'
ELECTRON_VERSION='__ELECTRON_VERSION__'
ELECTRON_SHA256='__ELECTRON_SHA256__'
FILE='__ELECTRON_FILE__'
URL='__ELECTRON_URL__'
# Запасной вариант — официальный Electron без Widevine.
FALLBACK_VERSION='__FALLBACK_VERSION__'
FALLBACK_SHA256='__FALLBACK_SHA256__'
FALLBACK_FILE="electron-v${FALLBACK_VERSION}-linux-x64.zip"
FALLBACK_URL="https://github.com/electron/electron/releases/download/v${FALLBACK_VERSION}/${FALLBACK_FILE}"

HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
DATA_HOME=${XDG_DATA_HOME:-$HOME/.local/share}
DEST=${YRM_INSTALL_DIR:-$DATA_HOME/$APP_ID}
BIN_DIR=${YRM_BIN_DIR:-$HOME/.local/bin}
APPS_DIR=$DATA_HOME/applications

say() { printf '%s\n' "$*"; }
fail() { printf '\nОшибка: %s\n' "$*" >&2; exit 1; }

say "Установка $APP_NAME $APP_VERSION"
say ""
[ "$(uname -s)" = Linux ] || fail "этот установщик — для Linux."
[ "$(uname -m)" = x86_64 ] || fail "нужна 64-битная система x86_64 (у вас $(uname -m))."
[ -f "$HERE/app/app.asar" ] || fail "не найден app/app.asar — распакуйте архив целиком и запустите install.sh из папки ReMusic-setup."
[ -d "$HERE/app/app.asar.unpacked" ] || fail "в установщике нет app/app.asar.unpacked — без него не запустится минусовка. Скачайте установщик заново."
command -v sha256sum >/dev/null 2>&1 || fail "не найдена утилита sha256sum (пакет coreutils)."

TMP=$(mktemp -d "${TMPDIR:-/tmp}/yrm-setup.XXXXXX")
STAGE="$DEST.new"
trap 'rm -rf "$TMP" "$STAGE"' EXIT
trap 'exit 130' INT TERM

download() { # url file
  if command -v curl >/dev/null 2>&1; then
    curl -fL --retry 3 --progress-bar -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then
    wget -O "$2" "$1"
  else
    fail "нужен curl или wget."
  fi
}

ZIP=${YRM_ELECTRON_ZIP:-}
if [ -z "$ZIP" ] && [ -f "$HERE/$FILE" ]; then ZIP=$HERE/$FILE; fi
if [ -z "$ZIP" ] && [ -f "$HERE/$FALLBACK_FILE" ]; then ZIP=$HERE/$FALLBACK_FILE; fi
if [ -n "$ZIP" ]; then
  [ -f "$ZIP" ] || fail "файл не найден: $ZIP"
  say "Использую $ZIP"
else
  ZIP=$TMP/$FILE
  say "Скачиваю среду выполнения Electron $ELECTRON_VERSION с Widevine (около 120 МБ) с GitHub…"
  say "$URL"
  if ! download "$URL" "$ZIP"; then
    say "Не получилось. Скачиваю официальный Electron $FALLBACK_VERSION — без Widevine полные треки Spotify не включатся, остальное работает так же…"
    say "$FALLBACK_URL"
    ZIP=$TMP/$FALLBACK_FILE
    download "$FALLBACK_URL" "$ZIP" || fail "не удалось скачать — можно скачать файл вручную по одной из ссылок выше, положить рядом с install.sh и запустить установку снова."
  fi
fi

say "Проверяю контрольную сумму SHA-256…"
GOT=$(sha256sum "$ZIP" | cut -d ' ' -f 1)
[ "$GOT" = "$ELECTRON_SHA256" ] || [ "$GOT" = "$FALLBACK_SHA256" ] || fail "контрольная сумма не совпала ($GOT). Файл повреждён или подменён — удалите его и запустите установку снова."
if [ "$GOT" = "$FALLBACK_SHA256" ]; then say "Это официальный Electron: всё работает, кроме полных треков Spotify."; fi

say "Распаковываю…"
rm -rf "$STAGE"
mkdir -p "$STAGE"
if command -v unzip >/dev/null 2>&1; then
  unzip -q "$ZIP" -d "$STAGE"
elif command -v bsdtar >/dev/null 2>&1; then
  bsdtar -xf "$ZIP" -C "$STAGE"
elif command -v 7z >/dev/null 2>&1; then
  7z x -y -o"$STAGE" "$ZIP" >/dev/null
else
  fail "нужна утилита unzip (например: sudo apt install unzip или sudo dnf install unzip)."
fi

say "Собираю приложение…"
rm -f "$STAGE/resources/default_app.asar"
cp "$HERE/app/app.asar" "$STAGE/resources/app.asar"
rm -rf "$STAGE/resources/app.asar.unpacked"
cp -R "$HERE/app/app.asar.unpacked" "$STAGE/resources/app.asar.unpacked"
cp "$HERE/app/$APP_ID.png" "$STAGE/$APP_ID.png"
mv "$STAGE/electron" "$STAGE/$APP_ID"
for f in "$STAGE"/locales/*.pak; do
  case ${f##*/} in
    ru.pak | en-US.pak) ;;
    *) rm -f "$f" ;;
  esac
done

cat > "$STAGE/$APP_ID.sh" <<'LAUNCHER'
#!/bin/sh
# Запуск ReMusic. Если система запрещает непривилегированные user namespaces
# (Ubuntu 23.10+ и др.) и chrome-sandbox не настроен через SUID, Chromium не
# может включить песочницу и не стартует — в этом случае запускаем без неё.
APP_DIR=$(dirname -- "$(readlink -f -- "$0")")
export CHROME_DESKTOP=yandex-remusic.desktop
FLAGS=
if [ ! -u "$APP_DIR/chrome-sandbox" ]; then
  if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ] ||
    [ "$(cat /proc/sys/kernel/unprivileged_userns_clone 2>/dev/null)" = 0 ] ||
    [ "$(cat /proc/sys/user/max_user_namespaces 2>/dev/null)" = 0 ]; then
    FLAGS=--no-sandbox
  fi
fi
exec "$APP_DIR/yandex-remusic" $FLAGS "$@"
LAUNCHER

cat > "$STAGE/uninstall.sh" <<'UNINSTALL'
#!/bin/sh
# Удаление ReMusic: приложение, команда, ярлык и данные (настройки, журнал и токен).
APP_DIR=$(dirname -- "$(readlink -f -- "$0")")
DATA_HOME=${XDG_DATA_HOME:-$HOME/.local/share}
BIN=${YRM_BIN_DIR:-$HOME/.local/bin}/yandex-remusic
if [ -L "$BIN" ] && [ "$(readlink -f -- "$BIN")" = "$APP_DIR/yandex-remusic.sh" ]; then rm -f "$BIN"; fi
rm -f "$DATA_HOME/applications/yandex-remusic.desktop"
rm -rf "${XDG_CONFIG_HOME:-$HOME/.config}/Yandex ReMusic"
rm -rf "$APP_DIR"
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$DATA_HOME/applications" >/dev/null 2>&1 || true
fi
echo "ReMusic удалён."
UNINSTALL

chmod 755 "$STAGE/$APP_ID" "$STAGE/$APP_ID.sh" "$STAGE/uninstall.sh"
chmod -R go-w "$STAGE"

rm -rf "$DEST"
mkdir -p "$(dirname -- "$DEST")"
mv "$STAGE" "$DEST"

mkdir -p "$BIN_DIR" "$APPS_DIR"
ln -sf "$DEST/$APP_ID.sh" "$BIN_DIR/$APP_ID"
cat > "$APPS_DIR/$APP_ID.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=$APP_NAME
GenericName=Музыкальный плеер
Comment=Музыкальный клиент: Яндекс Музыка, Spotify, SoundCloud
Keywords=ReMusic;YRM;Yandex;Spotify;SoundCloud;Music;Яндекс;Музыка;
Exec="$DEST/$APP_ID.sh"
Icon=$DEST/$APP_ID.png
Terminal=false
Categories=AudioVideo;Audio;Player;
StartupWMClass=$APP_NAME
DESKTOP
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true
fi

say ""
say "Готово! $APP_NAME установлен в $DEST"
say "Запуск: из меню приложений или командой $BIN_DIR/$APP_ID"
say "Удаление: $DEST/uninstall.sh"
# Прежняя версия называлась Volna. Её не трогаем — только подсказываем, как удалить.
if [ -f "$DATA_HOME/volna/uninstall.sh" ]; then
  say ""
  say "Найдена прежняя версия приложения (Volna). Если она больше не нужна: $DATA_HOME/volna/uninstall.sh"
fi
