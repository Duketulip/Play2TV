@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion

echo ============================================================
echo   play2TV - Native Messaging Host 安装脚本
echo ============================================================
echo.
echo 步骤1: 获取扩展ID
echo.
echo 请先打开 Chrome 浏览器，在地址栏输入:
echo   chrome://extensions
echo.
echo 然后确保右上角的"开发者模式"已开启。
echo 找到 "play2TV" 扩展，查看显示的 ID（40字符的字符串）。
echo.
set /p EXT_ID=请输入扩展ID: 

if "%EXT_ID%"=="" (
    echo 错误：扩展ID不能为空！
    pause
    exit /b 1
)

echo.
echo 步骤2: 安装 Native Messaging Host
echo.

set "HOST_NAME=com.play2tv.ssdp"
set "EXT_DIR=%~dp0"
set "CMD_PATH=%EXT_DIR%ssdp-scanner.cmd"

set "MANIFEST_DIR=%LOCALAPPDATA%\Google\Chrome\User Data\NativeMessagingHosts"
if not exist "%MANIFEST_DIR%" mkdir "%MANIFEST_DIR%"

set "MANIFEST_PATH=%MANIFEST_DIR%\%HOST_NAME%.json"

echo {
    "name": "%HOST_NAME%",
    "description": "SSDP DLNA device scanner for play2TV",
    "path": "%CMD_PATH:\=\\%",
    "type": "stdio",
    "allowed_origins": ["chrome-extension://%EXT_ID%/"]
} > "%MANIFEST_PATH%"

reg add "HKCU\Software\Google\Chrome\NativeMessagingHosts\%HOST_NAME%" /ve /t REG_SZ /d "%MANIFEST_PATH%" /f >nul

echo.
echo ✓ Native Messaging Host 安装成功！
echo.
echo   Manifest: %MANIFEST_PATH%
echo   Registry: HKCU\Software\Google\Chrome\NativeMessagingHosts\%HOST_NAME%
echo.
echo ============================================================
echo 重要提醒：
echo ============================================================
echo 1. 如果 Chrome 当前正在运行，请完全关闭所有 Chrome 窗口后重新打开
echo 2. 在 chrome://extensions 中找到 play2TV，点击 ↻ 重新加载
echo 3. 打开任意网页，点击 play2TV 工具栏图标，点击"扫描 DLNA 设备"
echo.
echo 如果安装失败或需要卸载，请以管理员身份运行：
echo   reg delete "HKCU\Software\Google\Chrome\NativeMessagingHosts\%HOST_NAME%" /f
echo   del "%MANIFEST_PATH%"
echo.

pause
