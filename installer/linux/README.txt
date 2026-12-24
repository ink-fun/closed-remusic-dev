ReMusic __APP_VERSION__ — установщик для Linux (x64)

    tar xzf ReMusic-__APP_VERSION__-linux-setup.tar.gz
    cd ReMusic-setup
    ./install.sh

Скрипт скачает с GitHub среду выполнения Electron __ELECTRON_VERSION__ от castlabs
(около 120 МБ, с модулем защиты звука Widevine — он нужен для полных треков Spotify),
проверит её контрольную сумму SHA-256 и установит приложение для текущего
пользователя (root не нужен). Если сборку castlabs скачать не удалось — возьмёт
официальный Electron __FALLBACK_VERSION__ (всё, кроме полных треков Spotify, работает так же):
    приложение  ~/.local/share/yandex-remusic
    команда     ~/.local/bin/yandex-remusic
    ярлык       в меню приложений («ReMusic»)
Нужны curl или wget и unzip.

Удаление: ~/.local/share/yandex-remusic/uninstall.sh
(удаляются приложение, ярлык, настройки и токен).
Прежняя версия (Volna), если стояла, остаётся на месте: удалить её можно
командой ~/.local/share/volna/uninstall.sh.

Не получается войти? На экране входа есть «Проверить соединение» и «Настройки сети».
Журнал работы: ~/.config/Yandex ReMusic/logs/yrm.log (токены в него не пишутся).

Если скачивание не получается — скачайте один из файлов вручную:
  __ELECTRON_URL__
  (или официальный: https://github.com/electron/electron/releases/download/v__FALLBACK_VERSION__/electron-v__FALLBACK_VERSION__-linux-x64.zip)
положите его рядом с install.sh и запустите ./install.sh снова.
