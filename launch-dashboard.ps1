$taskRoot = Split-Path -Parent $PSCommandPath
$taskUrl = 'http://127.0.0.1:3000'

try {
  $null = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "$taskUrl/api/profiles"
  Start-Process $taskUrl
  exit 0
} catch {}

Start-Process -FilePath 'node.exe' -ArgumentList 'server.js' -WorkingDirectory $taskRoot -WindowStyle Hidden

for ($taskTry = 0; $taskTry -lt 8; $taskTry++) {
  Start-Sleep -Milliseconds 500
  try {
    $null = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "$taskUrl/api/profiles"
    Start-Process $taskUrl
    exit 0
  } catch {}
}

Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.MessageBox]::Show('The course dashboard could not start. Confirm Node.js is installed, then retry.', 'Course dashboard') | Out-Null
