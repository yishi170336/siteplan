@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -Command "$scriptPath = [regex]::Escape((Join-Path $PWD 'start.py')); $portable = Join-Path $PWD 'runtime\python.exe'; Get-CimInstance Win32_Process -Filter \"Name = 'python.exe'\" | Where-Object { $_.CommandLine -match ('\s\x22?' + $scriptPath + '\x22?(\s|$)') -or ($_.ExecutablePath -eq $portable -and $_.CommandLine -match '\sstart\.py(\s|$)') } | ForEach-Object { Stop-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }"
