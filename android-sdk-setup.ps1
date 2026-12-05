# 自动安装 Android 命令行构建链（无需 Android Studio）
# 装到 D:\Android\Sdk，只装构建 APK 必需的组件。
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$sdkRoot = 'D:\Android\Sdk'
$cmdlineDir = Join-Path $sdkRoot 'cmdline-tools'
$targetDir = Join-Path $cmdlineDir 'latest'

Write-Host "[1/5] 准备目录 $sdkRoot"
New-Item -ItemType Directory -Force -Path $cmdlineDir | Out-Null

if (-not (Test-Path (Join-Path $targetDir 'bin\sdkmanager.bat'))) {
    # 命令行工具的下载地址带构建号，从官方仓库清单里取当前可用版本
    $candidates = @(
        'https://dl.google.com/android/repository/commandlinetools-win-13114758_latest.zip',
        'https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip',
        'https://dl.google.com/android/repository/commandlinetools-win-10406996_latest.zip',
        'https://dl.google.com/android/repository/commandlinetools-win-9477386_latest.zip'
    )

    $zipPath = Join-Path $env:TEMP 'android-cmdline-tools.zip'
    $downloaded = $false
    foreach ($url in $candidates) {
        try {
            Write-Host "[2/5] 下载命令行工具: $url"
            Invoke-WebRequest -Uri $url -OutFile $zipPath -UseBasicParsing -TimeoutSec 600
            $downloaded = $true
            break
        } catch {
            Write-Host "      该地址不可用，换下一个：$($_.Exception.Message)"
        }
    }
    if (-not $downloaded) { throw '所有命令行工具下载地址都失败了' }

    Write-Host "[3/5] 解压命令行工具"
    $extractDir = Join-Path $env:TEMP 'android-cmdline-extract'
    if (Test-Path $extractDir) { Remove-Item $extractDir -Recurse -Force }
    Expand-Archive -Path $zipPath -DestinationPath $extractDir -Force

    if (Test-Path $targetDir) { Remove-Item $targetDir -Recurse -Force }
    Move-Item -Path (Join-Path $extractDir 'cmdline-tools') -Destination $targetDir
    Remove-Item $zipPath -Force -ErrorAction SilentlyContinue
    Remove-Item $extractDir -Recurse -Force -ErrorAction SilentlyContinue
} else {
    Write-Host "[2/5] 命令行工具已存在，跳过下载"
    Write-Host "[3/5] 跳过解压"
}

$env:ANDROID_HOME = $sdkRoot
$env:ANDROID_SDK_ROOT = $sdkRoot
# 本机是 JDK 21，但 sdkmanager 的版本检测会误判，按官方提示跳过
$env:SKIP_JDK_VERSION_CHECK = '1'
$sdkmanager = Join-Path $targetDir 'bin\sdkmanager.bat'

Write-Host "[4/5] 接受 SDK 许可协议"
# sdkmanager 会逐条询问，全部回答 y
$yes = ("y`n" * 60)
$yes | & $sdkmanager --sdk_root=$sdkRoot --licenses 2>&1 | Select-Object -Last 3

Write-Host "[5/5] 安装构建所需组件（platform-tools / android-35 / build-tools 35）"
& $sdkmanager --sdk_root=$sdkRoot --install `
    'platform-tools' `
    'platforms;android-35' `
    'build-tools;35.0.0' 2>&1 | Select-Object -Last 10

# 不依赖退出码，直接检查产物是否真的装上了
$platformDir = Join-Path $sdkRoot 'platforms\android-35'
$buildToolsDir = Join-Path $sdkRoot 'build-tools\35.0.0'
if (-not (Test-Path $platformDir)) { throw "缺少 $platformDir，SDK 平台没装上" }
if (-not (Test-Path $buildToolsDir)) { throw "缺少 $buildToolsDir，构建工具没装上" }
if (-not (Test-Path (Join-Path $sdkRoot 'platform-tools\adb.exe'))) { throw '缺少 adb，platform-tools 没装上' }

Write-Host ''
Write-Host '=== Android SDK 就绪 ==='
Write-Host "ANDROID_HOME = $sdkRoot"
Get-ChildItem (Join-Path $sdkRoot 'platforms') -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "  platform: $($_.Name)" }
Get-ChildItem (Join-Path $sdkRoot 'build-tools') -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "  build-tools: $($_.Name)" }
Write-Host 'SDK_SETUP_DONE'
