# Jalankan server catur + Cloudflare Quick Tunnel (tanpa akun).
# Pemakaian:  powershell -ExecutionPolicy Bypass -File start.ps1
# Untuk tunnel bernama sendiri:  .\start.ps1 -TunnelName nama-tunnel
param([int]$Port = 8787, [string]$TunnelName = "")
Set-Location $PSScriptRoot
$env:PORT = $Port
$server = Start-Process node -ArgumentList "server/index.js" -PassThru -NoNewWindow
Start-Sleep 1
try {
  if ($TunnelName) { & cloudflared tunnel run $TunnelName }
  else { & cloudflared tunnel --url "http://localhost:$Port" --no-autoupdate }
} finally {
  if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id -Force }
}
