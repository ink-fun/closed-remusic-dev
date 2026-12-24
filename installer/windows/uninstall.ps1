# ReMusic — удаление. Запускается из «Параметры → Приложения» или вручную.
# Удаляет приложение, ярлыки и данные (настройки, журнал и токен в %APPDATA%\Yandex ReMusic).
$ErrorActionPreference = 'SilentlyContinue'
$AppName = 'ReMusic'
$DataName = 'Yandex ReMusic'   # папка данных осталась от прежнего названия
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path

Get-Process -Name $AppName |
  Where-Object { $_.Path -and $_.Path.StartsWith($dir, [StringComparison]::OrdinalIgnoreCase) } |
  Stop-Process -Force
Start-Sleep -Milliseconds 800

foreach ($folder in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) {
  if ($folder) { Remove-Item -LiteralPath ([IO.Path]::Combine($folder, "$AppName.lnk")) -Force }
}
Remove-Item -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\YandexReMusic' -Recurse -Force
if ($env:APPDATA) { Remove-Item -LiteralPath ([IO.Path]::Combine($env:APPDATA, $DataName)) -Recurse -Force }

Set-Location -LiteralPath ([IO.Path]::GetTempPath())
Remove-Item -LiteralPath $dir -Recurse -Force

try {
  Add-Type -AssemblyName PresentationFramework
  [void][System.Windows.MessageBox]::Show("$AppName удалён.", $AppName)
} catch { }
