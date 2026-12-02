param([switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$log = Join-Path $PSScriptRoot 'installation.log'
$transcript = $false
try {
    Start-Transcript -Path $log -Append | Out-Null
    $transcript = $true
    if (!(Test-Path -LiteralPath 'package-lock.json')) { throw '请先完整解压项目，再运行安装脚本。' }
    function Test-Node([string]$exe) {
        try {
            $v = & $exe -p 'process.versions.node' 2>$null
            return ($LASTEXITCODE -eq 0 -and [version]$v -ge [version]'24.14.0')
        } catch { return $false }
    }
    $runtime = Join-Path $PSScriptRoot '.runtime'
    $node = Join-Path $runtime 'node.exe'
    if (!(Test-Node $node)) {
        $system = Get-Command node.exe -ErrorAction SilentlyContinue
        if ($system -and (Test-Node $system.Source)) { $node = $system.Source }
        elseif ($CheckOnly) { throw '未发现 Node.js 24.14.0 或更高版本。请运行一键安装。' }
        else {
            $arch = $env:PROCESSOR_ARCHITECTURE
            if ($env:PROCESSOR_ARCHITEW6432) { $arch = $env:PROCESSOR_ARCHITEW6432 }
            switch ($arch) { 'AMD64' { $arch = 'x64' } 'ARM64' { $arch = 'arm64' } default { throw '仅支持64位 Windows（x64/ARM64）。' } }
            # Pinned runtime; HTTPS plus the official SHA-256 manifest protects transfer integrity.
            $version = '24.14.1'
            $name = "node-v$version-win-$arch"
            $base = "https://nodejs.org/dist/v$version"
            $temp = Join-Path $PSScriptRoot ('.install-' + [guid]::NewGuid().ToString('N'))
            New-Item -ItemType Directory -Path $temp | Out-Null
            [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
            Write-Host '正在从 nodejs.org 下载 Node.js（不需要管理员权限）...'
            Invoke-WebRequest "$base/SHASUMS256.txt" -UseBasicParsing -OutFile "$temp/checksums.txt" -TimeoutSec 120
            Invoke-WebRequest "$base/$name.zip" -UseBasicParsing -OutFile "$temp/node.zip" -TimeoutSec 300
            $line = @(Get-Content "$temp/checksums.txt" | Where-Object { $_ -match ('^[a-fA-F0-9]{64}\s+' + [regex]::Escape("$name.zip") + '$') })
            if ($line.Count -ne 1) { throw '官方清单中找不到对应安装包，停止安装。' }
            $expected = ($line[0] -split '\s+')[0]
            if ((Get-FileHash "$temp/node.zip" -Algorithm SHA256).Hash -ne $expected) { throw '下载校验失败，请检查网络后重试。' }
            Expand-Archive -LiteralPath "$temp/node.zip" -DestinationPath "$temp/extracted"
            $candidate = Join-Path "$temp/extracted" $name
            if (!(Test-Node "$candidate/node.exe")) { throw '下载的 Node.js 无法运行。' }
            if (Test-Path -LiteralPath $runtime) { Move-Item -LiteralPath $runtime -Destination ($runtime + '.previous-' + [guid]::NewGuid().ToString('N')) }
            Move-Item -LiteralPath $candidate -Destination $runtime
            $node = Join-Path $runtime 'node.exe'
            Write-Host "下载临时文件保留在 $temp，可在安装成功后手动清理。"
        }
    }
    $env:PATH = (Split-Path $node) + ';' + $env:PATH
    $npm = Join-Path (Split-Path $node) 'npm.cmd'
    if (!(Test-Path -LiteralPath $npm)) { throw 'Node.js 可用但缺少 npm，请参照手动安装说明修复。' }
    Write-Host "使用 Node.js：$node"
    & $node -v
    if (!$CheckOnly) {
        # npm ci replaces node_modules. Do not run while the production server is active.
        foreach ($port in @(3180,3182)) {
            $client = New-Object Net.Sockets.TcpClient
            try { $task = $client.ConnectAsync('127.0.0.1',$port); if ($task.Wait(500) -and $client.Connected) { throw "端口 $port 正在使用。请先停止签到服务再安装依赖，避免影响正在使用的系统。" } }
            catch [AggregateException] { }
            finally { $client.Dispose() }
        }
        Write-Host '正在安装锁定版本的依赖，首次安装需要联网...'
        & $npm ci --no-fund --no-audit
        if ($LASTEXITCODE -ne 0) { throw '依赖安装失败，请检查网络或代理，然后重新运行。' }
    }
    & $node --input-type=module -e "import sharp from 'sharp'; import 'exifr'; import {DatabaseSync} from 'node:sqlite'; const db=new DatabaseSync(':memory:'); db.close(); await sharp({create:{width:2,height:2,channels:3,background:'white'}}).png().toBuffer(); console.log('Node.js、SQLite、照片处理依赖检查通过');"
    if ($LASTEXITCODE -ne 0) { throw '依赖检查失败，请重新运行一键安装或查看手动说明。' }
    Write-Host '安装/检查成功。双击“启动签到系统.cmd”启动；管理员密码和 data 数据不变。' -ForegroundColor Green
    exit 0
} catch {
    Write-Host ('安装失败：' + $_.Exception.Message) -ForegroundColor Red
    Write-Host '请保留 installation.log，并按“安装与迁移说明.md”中的手动流程处理。不要删除 data。'
    exit 1
} finally { if ($transcript) { Stop-Transcript | Out-Null } }
