$taskRoot = Split-Path -Parent $PSCommandPath
$targetPort = 3000
$explicitPort = $false
if ($env:DASHBOARD_PORT) {
  $parsedPort = 0
  if ([int]::TryParse($env:DASHBOARD_PORT, [ref]$parsedPort) -and $parsedPort -ge 1 -and $parsedPort -le 65535) {
    $targetPort = $parsedPort
    $explicitPort = $true
  }
}
$taskUrl = "http://127.0.0.1:$targetPort"

function Get-Sha256Short([string]$text) {
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($text)
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $hash = $sha.ComputeHash($bytes)
    return ([BitConverter]::ToString($hash).Replace('-', '').ToLowerInvariant()).Substring(0, 24)
  } finally {
    $sha.Dispose()
  }
}

function Resolve-FromRoot([string]$base, [string]$p) {
  if ([System.IO.Path]::IsPathRooted($p)) { return [System.IO.Path]::GetFullPath($p) }
  return [System.IO.Path]::GetFullPath((Join-Path $base $p))
}
$dataPath = if ($env:DASHBOARD_DATA) { Resolve-FromRoot $taskRoot $env:DASHBOARD_DATA } else { [System.IO.Path]::GetFullPath((Join-Path $taskRoot 'profiles.json')) }
$profilesDir = if ($env:DASHBOARD_PROFILES) { Resolve-FromRoot $taskRoot $env:DASHBOARD_PROFILES } else { [System.IO.Path]::GetFullPath((Join-Path $taskRoot 'profiles')) }
$rootNorm = ([System.IO.Path]::GetFullPath($taskRoot)).ToLowerInvariant()
$dataNorm = $dataPath.ToLowerInvariant()
$profNorm = $profilesDir.ToLowerInvariant()
$expectedFingerprint = Get-Sha256Short ("$rootNorm`n$dataNorm`n$profNorm")
$expectedDataFingerprint = Get-Sha256Short ("$dataNorm`n$profNorm")

function Get-ListeningPortSet {
  $set = New-Object 'System.Collections.Generic.HashSet[int]'
  try {
    $listeners = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    foreach ($ep in $listeners) {
      [void]$set.Add($ep.Port)
    }
  } catch {}
  return $set
}

function Get-DashboardRuntimeStatus([string]$baseUrl, [int]$timeoutMs = 1500) {
  try {
    $req = [System.Net.HttpWebRequest]::Create("$baseUrl/api/runtime")
    $req.Method = 'GET'
    $req.Timeout = $timeoutMs
    $req.ReadWriteTimeout = $timeoutMs
    $req.AllowAutoRedirect = $false
    $req.Proxy = $null
    $resp = $req.GetResponse()
    try {
      if ([int]$resp.StatusCode -ne 200) { return 'non_dashboard' }
      $reader = New-Object System.IO.StreamReader($resp.GetResponseStream(), [System.Text.Encoding]::UTF8)
      try {
        $buf = New-Object char[] 524288
        $read = $reader.ReadBlock($buf, 0, $buf.Length)
        if ($read -ge $buf.Length -and $reader.Peek() -ge 0) { return 'non_dashboard' }
        $text = New-Object string ($buf, 0, $read)
      } finally {
        $reader.Dispose()
      }
    } finally {
      $resp.Dispose()
    }
    $runtime = $text | ConvertFrom-Json
    if ($null -eq $runtime.schedule -or $null -eq $runtime.profiles) { return 'non_dashboard' }
    if ($null -eq $runtime.instance -or $runtime.instance.app -ne 'zhengfang-course-dashboard' -or -not $runtime.instance.fingerprint) {
      return 'legacy_or_unknown'
    }
    if ($runtime.instance.fingerprint -eq $expectedFingerprint) { return 'same' }
    if ($runtime.instance.dataFingerprint -eq $expectedDataFingerprint) { return 'same_data_other_copy' }
    return 'other_copy'
  } catch {
    return 'unreachable'
  }
}

function Show-LauncherAlert([string]$message) {
  if ($env:DASHBOARD_NO_BROWSER -ne '1') {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show($message, '正方选课控制台') | Out-Null
  } else {
    Write-Error $message
  }
}

$instFile = Join-Path $profilesDir '.instance.json'
if (Test-Path -LiteralPath $instFile) {
  try {
    $prev = Get-Content -LiteralPath $instFile -Raw | ConvertFrom-Json
    if ($prev -and $prev.dataFingerprint -eq $expectedDataFingerprint -and $prev.port -ge 1 -and $prev.port -le 65535) {
      $prevUrl = "http://127.0.0.1:$($prev.port)"
      $prevSt = Get-DashboardRuntimeStatus $prevUrl 1000
      if ($prevSt -eq 'same' -and (-not $explicitPort -or $prev.port -eq $targetPort)) {
        if ($env:DASHBOARD_NO_BROWSER -ne '1') { Start-Process -FilePath $prevUrl }
        exit 0
      } elseif ($prevSt -eq 'same' -or $prevSt -eq 'same_data_other_copy') {
        Show-LauncherAlert "当前数据目录已由端口 $($prev.port) 上的控制台实例占用。请先关闭原有实例，或使用同一端口打开，避免重复争用数据。"
        exit 1
      }
    }
  } catch {}
}

$listening = Get-ListeningPortSet
$portBusy = $listening.Contains($targetPort)
if ($portBusy) {
  $st = Get-DashboardRuntimeStatus $taskUrl 1200
  if ($st -eq 'same') {
    if ($env:DASHBOARD_NO_BROWSER -ne '1') { Start-Process -FilePath $taskUrl }
    exit 0
  } elseif ($st -eq 'other_copy' -or $st -eq 'same_data_other_copy') {
    Show-LauncherAlert "端口 $targetPort 正在运行另一个目录的控制台副本，已拒绝静默复用。请先确认并关闭不需要的实例，或设置 DASHBOARD_PORT 指定其他空闲端口。"
    exit 1
  } elseif ($st -eq 'legacy_or_unknown') {
    Show-LauncherAlert "端口 $targetPort 正在运行旧版或身份不明的控制台服务，已拒绝静默复用。请先确认其归属并关闭后重试，或通过 DASHBOARD_PORT 指定其他空闲端口。"
    exit 1
  } else {
    Show-LauncherAlert "端口 $targetPort 已被其他程序占用。请通过 DASHBOARD_PORT 指定其他空闲端口后重试。"
    exit 1
  }
}

if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) {
  Show-LauncherAlert "未检测到 Node.js（node.exe）。请先安装 Node.js 20 或更高 LTS 版本并勾选 Add to PATH，然后重新打开。"
  exit 1
}
$env:DASHBOARD_LAUNCHER_GUI = '1'
Start-Process -FilePath 'node.exe' -ArgumentList 'server.js' -WorkingDirectory $taskRoot -WindowStyle Hidden

$sw = [System.Diagnostics.Stopwatch]::StartNew()
for ($taskTry = 0; $taskTry -lt 200; $taskTry++) {
  if ($sw.ElapsedMilliseconds -ge 10000) { break }
  $listening = Get-ListeningPortSet
  if (($listening.Count -eq 0 -or $listening.Contains($targetPort)) -and ((Get-DashboardRuntimeStatus $taskUrl 800) -eq 'same')) {
    if ($env:DASHBOARD_NO_BROWSER -ne '1') {
      Start-Process $taskUrl
    }
    exit 0
  }
  Start-Sleep -Milliseconds 25
}

Show-LauncherAlert "未能在端口 $targetPort 启动正方选课控制台。请确认已安装 Node.js 20+ 与依赖（npm.cmd ci），且端口未被占用。"
exit 1
