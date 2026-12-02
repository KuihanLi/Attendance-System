param([switch]$Stop)
$ErrorActionPreference='Stop'
Set-Location -LiteralPath (Split-Path $PSScriptRoot)
$root=(Get-Location).Path
$home=Join-Path $root '.updates'
New-Item -ItemType Directory -Force $home | Out-Null
try {
 if ($Stop) {
  Set-Content -LiteralPath (Join-Path $home 'stop') -Value 'stop' -Encoding ascii
  Write-Host '已请求停止后台签到与更新程序。正在处理更新时，会在安全节点退出。'
  exit 0
 }
 function Find-Git {
  $g=Get-Command git.exe -ErrorAction SilentlyContinue
  if($g){return $g.Source}
  foreach($p in @("$env:ProgramFiles\Git\cmd\git.exe","$env:LOCALAPPDATA\Programs\Git\cmd\git.exe")){if(Test-Path -LiteralPath $p){return $p}}
 }
 $git=Find-Git
 if(!$git){
  $winget=Get-Command winget.exe -ErrorAction SilentlyContinue
  if($winget){
   Write-Host '未发现 Git，正在通过 Windows 软件包管理器安装...'
   & $winget.Source install --id Git.Git -e --source winget --silent --accept-package-agreements --accept-source-agreements
   if($LASTEXITCODE -ne 0){throw 'Git 自动安装失败，请查看屏幕错误后重试。'}
  } else {
   Write-Host '未发现 winget，正在下载 Git for Windows 官方安装程序...'
   [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
   $release=Invoke-RestMethod 'https://api.github.com/repos/git-for-windows/git/releases/latest' -Headers @{'User-Agent'='Attendance-System-Installer'} -TimeoutSec 60
   $arch=$env:PROCESSOR_ARCHITECTURE;if($env:PROCESSOR_ARCHITEW6432){$arch=$env:PROCESSOR_ARCHITEW6432}
   if($arch -eq 'ARM64'){$pattern='^Git-[0-9.]+-arm64.exe$'}elseif($arch -eq 'AMD64'){$pattern='^Git-[0-9.]+-64-bit.exe$'}else{throw '仅支持64位Windows。'}
   $asset=@($release.assets | Where-Object {$_.name -match $pattern})
   if($asset.Count -ne 1){throw '无法确定官方 Git 安装程序，请使用手动安装说明。'}
   $url=$asset[0].browser_download_url
   if($url -notlike 'https://github.com/git-for-windows/git/releases/download/*'){throw '下载地址校验失败'}
   $setup=Join-Path $home 'git-setup.exe'
   Invoke-WebRequest $url -UseBasicParsing -OutFile $setup -TimeoutSec 300
   if((Get-AuthenticodeSignature -LiteralPath $setup).Status -ne 'Valid'){throw 'Git 安装程序数字签名验证失败，未执行。'}
   $p=Start-Process -FilePath $setup -ArgumentList '/VERYSILENT /NORESTART /CURRENTUSER' -Wait -PassThru -WindowStyle Hidden
   if($p.ExitCode -ne 0){throw 'Git 安装失败，退出码：'+$p.ExitCode}
  }
  $git=Find-Git;if(!$git){throw '安装后仍找不到Git，请重新打开脚本。'}
 }
 $env:PATH=(Split-Path $git)+';'+$env:PATH
 $node=Join-Path $root '.runtime\node.exe'
 if(!(Test-Path -LiteralPath $node)){$n=Get-Command node.exe -ErrorAction SilentlyContinue;if($n){$node=$n.Source}else{throw '请先运行“一键安装.cmd”安装Node.js和项目依赖。'}}
 $active=$root
 $state=Join-Path $home 'state.json'
 if(Test-Path -LiteralPath $state){$saved=Get-Content -LiteralPath $state -Raw | ConvertFrom-Json;$active=[IO.Path]::GetFullPath($saved.active);if($active -ne $root -and !$active.StartsWith((Join-Path $home 'releases')+'\',[StringComparison]::OrdinalIgnoreCase)){throw '保存的版本路径无效。'}}
 $script=Join-Path $active 'scripts\updater.mjs'
 if(!(Test-Path -LiteralPath $script)){throw '缺少更新程序，请完整解压代码包。'}
 # Paths are quoted as individual arguments, never evaluated as commands.
 $p=Start-Process -FilePath $node -ArgumentList @(('"'+$script+'"'),('"'+$root+'"')) -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $home 'launcher.stdout.log') -RedirectStandardError (Join-Path $home 'launcher.stderr.log')
 Start-Sleep -Seconds 3
 if($p.HasExited){throw '后台启动失败或已运行。请查看 .updates\launcher.stderr.log 和 updater.log。'}
 Write-Host '后台已启动：签到服务运行，立即检查一次更新，之后每小时检查。'
 Write-Host '关闭请双击“停止后台服务.cmd”。运行日志：.updates\updater.log'
} catch {Write-Host $_.Exception.Message -ForegroundColor Red;exit 1}
