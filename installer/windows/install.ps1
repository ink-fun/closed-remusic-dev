# ReMusic — установщик для Windows 10/11 (x64).
# Скачивает с GitHub среду выполнения Electron от castlabs (с модулем защиты звука Widevine —
# он нужен для полных треков Spotify), проверяет её контрольную сумму SHA-256 и собирает
# приложение в %LOCALAPPDATA%\Programs\ReMusic. Если эту сборку скачать не удалось —
# берёт официальный Electron (всё, кроме полных треков Spotify, работает так же).
# rcedit (app\rcedit-x64.exe) записывает в программу её имя и значок, чтобы в диспетчере задач
# она называлась «ReMusic», а не «Electron».
# Права администратора не нужны.
#
# Параметры (необязательные):
#   -ElectronZip <путь>   использовать заранее скачанный zip среды Electron (castlabs или официальный)
#   -KeepElectronName     не менять имя программы (в диспетчере задач останется «Electron»;
#                         файл среды castlabs остаётся нетронутым вместе с его подписью)
#   -InstallDir <папка>   другая папка установки
#   -NoShortcuts          не создавать ярлыки
#   -NoLaunch             не запускать приложение после установки

param(
  [string]$ElectronZip = '',
  [string]$InstallDir = '',
  [switch]$KeepElectronName,
  [switch]$NoShortcuts,
  [switch]$NoLaunch
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$AppName = 'ReMusic'
$AppId = 'YRM.YandexReMusic'      # AppUserModelID — тот же, что задаёт само приложение
$RegName = 'YandexReMusic'
$AppVersion = '__APP_VERSION__'
$ElectronVersion = '__ELECTRON_VERSION__'
$ElectronSha256 = '__ELECTRON_SHA256__'
$ElectronFile = '__ELECTRON_FILE__'
$ElectronUrl = '__ELECTRON_URL__'
# Запасной вариант — официальный Electron без Widevine.
$FallbackVersion = '__FALLBACK_VERSION__'
$FallbackSha256 = '__FALLBACK_SHA256__'
$FallbackFile = "electron-v$FallbackVersion-win32-x64.zip"
$FallbackUrl = "https://github.com/electron/electron/releases/download/v$FallbackVersion/$FallbackFile"
$UninstallRoot = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'

$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$Payload = Join-Path $Here 'app'
$OnWindows = $env:OS -eq 'Windows_NT'

function Say([string]$Text, [string]$Color = 'Gray') { Write-Host $Text -ForegroundColor $Color }

function Fail([string]$Text) {
  Write-Host ''
  Write-Host "Ошибка: $Text" -ForegroundColor Red
  exit 1
}

function PathOf { [IO.Path]::Combine([string[]]$args) }

function Get-Remote([string]$Url, [string]$OutFile) {
  $curl = $null
  if ($env:SystemRoot) { $curl = PathOf $env:SystemRoot 'System32' 'curl.exe' }
  if ($curl -and (Test-Path -LiteralPath $curl)) {
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $curl --fail --location --retry 3 --progress-bar --output $OutFile $Url
    $code = $LASTEXITCODE
    $ErrorActionPreference = $saved
    if ($code -eq 0) { return }
    Say 'curl не справился, пробую встроенный загрузчик Windows…' 'Yellow'
  }
  $wc = New-Object System.Net.WebClient
  $wc.Headers.Add('User-Agent', "YRM-Setup/$AppVersion")
  $wc.DownloadFile($Url, $OutFile)
}

# Записывает в ярлык System.AppUserModel.ID: тогда Windows связывает окно приложения
# с ярлыком (закрепление на панели задач, имя и значок в системных медиа-кнопках).
function Set-ShortcutAppId([string]$Lnk, [string]$Id) {
  if (-not ('YrmSetup.ShortcutAppId' -as [type])) {
    Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

namespace YrmSetup {
  [StructLayout(LayoutKind.Sequential, Pack = 4)]
  public struct PropertyKey {
    public Guid FormatId;
    public uint PropertyId;
  }

  [StructLayout(LayoutKind.Explicit, Size = 24)]
  public struct PropVariant {
    [FieldOffset(0)] public ushort VarType;
    [FieldOffset(8)] public IntPtr Pointer;
  }

  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPropertyStore {
    [PreserveSig] int GetCount(out uint count);
    [PreserveSig] int GetAt(uint index, out PropertyKey key);
    [PreserveSig] int GetValue(ref PropertyKey key, out PropVariant value);
    [PreserveSig] int SetValue(ref PropertyKey key, ref PropVariant value);
    [PreserveSig] int Commit();
  }

  [ComImport, Guid("00021401-0000-0000-C000-000000000046"), ClassInterface(ClassInterfaceType.None)]
  public class CShellLink { }

  public static class ShortcutAppId {
    public static void Set(string path, string appId) {
      object link = new CShellLink();
      try {
        IPersistFile file = (IPersistFile)link;
        file.Load(path, 2);
        IPropertyStore store = (IPropertyStore)link;
        PropertyKey key = new PropertyKey();
        key.FormatId = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
        key.PropertyId = 5;
        PropVariant value = new PropVariant();
        value.VarType = 31;
        value.Pointer = Marshal.StringToCoTaskMemUni(appId);
        try {
          int hr = store.SetValue(ref key, ref value);
          if (hr != 0) Marshal.ThrowExceptionForHR(hr);
          hr = store.Commit();
          if (hr != 0) Marshal.ThrowExceptionForHR(hr);
        } finally {
          Marshal.FreeCoTaskMem(value.Pointer);
        }
        file.Save(path, true);
      } finally {
        Marshal.ReleaseComObject(link);
      }
    }
  }
}
'@
  }
  [YrmSetup.ShortcutAppId]::Set($Lnk, $Id)
}

Write-Host ''
Say "Установка $AppName $AppVersion" 'Cyan'
Write-Host ''

if (-not (Test-Path -LiteralPath (PathOf $Payload 'app.asar'))) {
  Fail 'не найден файл app\app.asar. Распакуйте архив целиком («Извлечь всё…») и запустите install.cmd из распакованной папки.'
}
if (-not (Test-Path -LiteralPath (PathOf $Payload 'app.asar.unpacked'))) {
  Fail 'в установщике нет app\app.asar.unpacked — без него не запустится минусовка. Скачайте установщик заново.'
}
if ($OnWindows -and -not [Environment]::Is64BitOperatingSystem) { Fail 'нужна 64-битная Windows 10 или 11.' }

if (-not $InstallDir) {
  $base = $env:LOCALAPPDATA
  if (-not $base) { $base = PathOf $HOME '.local' 'share' }
  $InstallDir = PathOf $base 'Programs' $AppName
}
$InstallDir = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\', '/')
$Stage = "$InstallDir.new"

if ($OnWindows) {
  $running = @(Get-Process -Name $AppName -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and $_.Path.StartsWith($InstallDir, [StringComparison]::OrdinalIgnoreCase) })
  if ($running.Count -gt 0) { Fail "$AppName сейчас запущен. Закройте приложение и запустите установку ещё раз." }
}

try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }

$Temp = PathOf ([IO.Path]::GetTempPath()) ('yrm-setup-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $Temp -Force | Out-Null
try {
  $zip = $ElectronZip
  if (-not $zip) {
    foreach ($name in @($ElectronFile, $FallbackFile)) {
      $local = PathOf $Here $name
      if (-not $zip -and (Test-Path -LiteralPath $local)) { $zip = $local }
    }
  }
  if ($zip) {
    if (-not (Test-Path -LiteralPath $zip)) { Fail "файл не найден: $zip" }
    $zip = (Resolve-Path -LiteralPath $zip).Path
    Say "Использую $zip"
  } else {
    $zip = PathOf $Temp $ElectronFile
    Say "Скачиваю среду выполнения Electron $ElectronVersion с Widevine (около 150 МБ) с GitHub…" 'Cyan'
    Say $ElectronUrl 'DarkGray'
    $got = $false
    try { Get-Remote $ElectronUrl $zip; $got = $true }
    catch { Say ('не получилось: ' + $_.Exception.Message) 'Yellow' }
    if (-not $got) {
      Say "Скачиваю официальный Electron $FallbackVersion — без Widevine полные треки Spotify не включатся, остальное работает так же…" 'Yellow'
      Say $FallbackUrl 'DarkGray'
      $zip = PathOf $Temp $FallbackFile
      try { Get-Remote $FallbackUrl $zip }
      catch { Fail ('не удалось скачать файл: ' + $_.Exception.Message + "`nМожно скачать его вручную по одной из ссылок выше, положить рядом с install.cmd и запустить установку снова.") }
    }
  }

  Say 'Проверяю контрольную сумму SHA-256…'
  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash.ToLowerInvariant()
  if (@($ElectronSha256, $FallbackSha256) -notcontains $hash) {
    Fail "контрольная сумма не совпала ($hash). Файл повреждён или подменён — удалите его и запустите установку снова."
  }
  if ($hash -eq $FallbackSha256) { Say 'Это официальный Electron: всё работает, кроме полных треков Spotify.' 'Yellow' }

  Say 'Распаковываю…'
  if (Test-Path -LiteralPath $Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory($zip, $Stage)

  Say 'Собираю приложение…'
  $res = PathOf $Stage 'resources'
  Remove-Item -LiteralPath (PathOf $res 'default_app.asar') -Force -ErrorAction SilentlyContinue
  Copy-Item -LiteralPath (PathOf $Payload 'app.asar') -Destination (PathOf $res 'app.asar') -Force
  Copy-Item -LiteralPath (PathOf $Payload 'app.asar.unpacked') -Destination (PathOf $res 'app.asar.unpacked') -Recurse -Force
  Copy-Item -LiteralPath (PathOf $Payload 'yrm.ico') -Destination (PathOf $Stage 'yrm.ico') -Force
  Copy-Item -LiteralPath (PathOf $Payload 'uninstall.ps1') -Destination (PathOf $Stage 'uninstall.ps1') -Force
  $StageExe = PathOf $Stage "$AppName.exe"
  Move-Item -LiteralPath (PathOf $Stage 'electron.exe') -Destination $StageExe
  # Имя, описание и значок программы — в диспетчере задач она будет «ReMusic», а не «Electron».
  $renamed = $false
  $rcedit = PathOf $Payload 'rcedit-x64.exe'
  if ($OnWindows -and -not $KeepElectronName -and (Test-Path -LiteralPath $rcedit)) {
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $ver = ($AppVersion -replace '[^0-9.]', '')
    & $rcedit $StageExe `
      --set-version-string 'FileDescription' $AppName `
      --set-version-string 'ProductName' $AppName `
      --set-version-string 'CompanyName' 'YRM' `
      --set-version-string 'InternalName' $AppName `
      --set-version-string 'OriginalFilename' "$AppName.exe" `
      --set-version-string 'LegalCopyright' 'ReMusic' `
      --set-file-version $ver `
      --set-product-version $ver `
      --set-icon (PathOf $Payload 'yrm.ico') 2>&1 | Out-Null
    $code = $LASTEXITCODE
    $ErrorActionPreference = $saved
    if ($code -eq 0) { $renamed = $true }
    else { Say 'Не удалось записать имя программы — в диспетчере задач она будет называться «Electron». На работу это не влияет.' 'Yellow' }
  }
  # Файл программы не менялся — подпись castlabs (electron.exe.sig) остаётся действительной под новым именем.
  $sig = PathOf $Stage 'electron.exe.sig'
  if (-not $renamed -and (Test-Path -LiteralPath $sig)) { Move-Item -LiteralPath $sig -Destination "$StageExe.sig" }
  Get-ChildItem -LiteralPath (PathOf $Stage 'locales') -Filter '*.pak' |
    Where-Object { @('ru.pak', 'en-US.pak') -notcontains $_.Name } |
    Remove-Item -Force

  if (Test-Path -LiteralPath $InstallDir) {
    try { Remove-Item -LiteralPath $InstallDir -Recurse -Force }
    catch { Fail "не удалось заменить предыдущую версию — возможно, $AppName ещё запущен. Закройте приложение и повторите." }
  }
  Move-Item -LiteralPath $Stage -Destination $InstallDir
} finally {
  Remove-Item -LiteralPath $Temp -Recurse -Force -ErrorAction SilentlyContinue
  if (Test-Path -LiteralPath $Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force -ErrorAction SilentlyContinue }
}

$Exe = PathOf $InstallDir "$AppName.exe"
$Ico = PathOf $InstallDir 'yrm.ico'

if ($OnWindows) {
  # Переход со старого названия «Yandex ReMusic»: убираем прежнюю папку программы и её ярлыки.
  # Данные (%APPDATA%\Yandex ReMusic) не трогаем — новая версия читает их оттуда же.
  $Legacy = 'Yandex ReMusic'
  $legacyDir = PathOf (Split-Path -Parent $InstallDir) $Legacy
  if ($legacyDir -ne $InstallDir -and (Test-Path -LiteralPath $legacyDir)) {
    Get-Process -Name $Legacy -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $legacyDir -Recurse -Force -ErrorAction SilentlyContinue
  }
  foreach ($folder in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) {
    if ($folder) { Remove-Item -LiteralPath (PathOf $folder "$Legacy.lnk") -Force -ErrorAction SilentlyContinue }
  }
  if (-not $NoShortcuts) {
    $links = @()
    try {
      $shell = New-Object -ComObject WScript.Shell
      foreach ($folder in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) {
        if (-not $folder) { continue }
        $path = PathOf $folder "$AppName.lnk"
        $lnk = $shell.CreateShortcut($path)
        $lnk.TargetPath = $Exe
        $lnk.WorkingDirectory = $InstallDir
        $lnk.IconLocation = "$Ico,0"
        $lnk.Description = 'ReMusic — музыкальный клиент'
        $lnk.Save()
        $links += $path
      }
    } catch {
      Say ('Не удалось создать ярлыки: ' + $_.Exception.Message) 'Yellow'
    }
    foreach ($path in $links) {
      try { Set-ShortcutAppId $path $AppId } catch { }
    }
  }
  try {
    $key = PathOf $UninstallRoot $RegName
    New-Item -Path $key -Force | Out-Null
    $sizeKb = [int]((Get-ChildItem -LiteralPath $InstallDir -Recurse -File | Measure-Object -Property Length -Sum).Sum / 1KB)
    $props = [ordered]@{
      DisplayName     = $AppName
      DisplayVersion  = $AppVersion
      Publisher       = 'ReMusic'
      DisplayIcon     = $Ico
      InstallLocation = $InstallDir
      UninstallString = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + (PathOf $InstallDir 'uninstall.ps1') + '"'
    }
    foreach ($name in $props.Keys) { New-ItemProperty -Path $key -Name $name -Value $props[$name] -PropertyType String -Force | Out-Null }
    foreach ($name in @('NoModify', 'NoRepair')) { New-ItemProperty -Path $key -Name $name -Value 1 -PropertyType DWord -Force | Out-Null }
    New-ItemProperty -Path $key -Name 'EstimatedSize' -Value $sizeKb -PropertyType DWord -Force | Out-Null
  } catch {
    Say ('Не удалось зарегистрировать удаление в «Приложениях»: ' + $_.Exception.Message) 'Yellow'
  }
}

Write-Host ''
Say "Готово! $AppName установлен в $InstallDir" 'Green'
if ($OnWindows) {
  Say "Ярлыки — в меню «Пуск» и на рабочем столе. Удалить: Параметры → Приложения → $AppName."
  # Прежняя версия называлась Volna. Её не трогаем — только подсказываем, как удалить.
  if (Test-Path -LiteralPath (PathOf $UninstallRoot 'Volna')) {
    Say 'Найдена прежняя версия приложения (Volna). Если она больше не нужна, удалите её: Параметры → Приложения → Volna.' 'Yellow'
  }
  if (-not $NoLaunch) { Start-Process -FilePath $Exe -WorkingDirectory $InstallDir }
}
exit 0
