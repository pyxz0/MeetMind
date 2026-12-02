$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$projectRoot = Split-Path -Parent $PSScriptRoot
$installRoot = Join-Path $projectRoot '.tools/ffmpeg'
New-Item -ItemType Directory -Force -Path $installRoot | Out-Null
$archive = Join-Path $installRoot 'ffmpeg-release-essentials.zip'
$checksumUrl = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip.sha256'
# This Windows build provider is linked by https://ffmpeg.org/download.html.
Invoke-WebRequest 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip' -OutFile $archive
$checksum = (Invoke-WebRequest $checksumUrl).Content
if ($checksum -is [byte[]]) { $checksum = [System.Text.Encoding]::UTF8.GetString($checksum) }
$expected = [regex]::Match([string]$checksum, '(?i)\b[a-f0-9]{64}\b').Value
$actual = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash
if (-not $expected -or $actual -ne $expected) { throw 'FFmpeg checksum mismatch; the downloaded file will not be used.' }
Expand-Archive -LiteralPath $archive -DestinationPath $installRoot -Force
$binary = Get-ChildItem -LiteralPath $installRoot -Recurse -File -Filter ffmpeg.exe | Select-Object -First 1
if (-not $binary) { throw 'FFmpeg executable was not found in the verified archive.' }
& $binary.FullName -version | Select-Object -First 1
Write-Output ('FFMPEG_PATH=' + $binary.FullName.Replace('\', '/'))
