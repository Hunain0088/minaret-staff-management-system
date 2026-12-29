# Run by START.cmd with administrator rights. REMOVE.cmd undoes every change made here.
param([string]$HostName, [string]$Ca, [string]$Node, [int]$HttpPort = 80, [int]$HttpsPort = 443)
$ErrorActionPreference = 'Stop'
$tag = '# Minaret Staff Portal'
try {
  Write-Host 'Minaret Staff Portal: setting up this computer' -ForegroundColor Cyan

  # 1. The name of the server, on this computer only
  $hosts = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
  $lines = @(Get-Content -LiteralPath $hosts -ErrorAction SilentlyContinue | Where-Object { $_ -notmatch [regex]::Escape($tag) })
  $lines += "127.0.0.1 $HostName $tag"
  Set-Content -LiteralPath $hosts -Value $lines -Encoding ASCII
  Write-Host "  Name $HostName added."

  # 2. The school's certificate. An older one from this program is replaced.
  $new = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 $Ca
  Get-ChildItem Cert:\LocalMachine\Root | Where-Object { $_.Subject -like '*Minaret Staff System CA*' -and $_.Thumbprint -ne $new.Thumbprint } | Remove-Item
  Import-Certificate -FilePath $Ca -CertStoreLocation Cert:\LocalMachine\Root | Out-Null
  Write-Host '  Certificate trusted.'

  # 3. Firewall: this program only, this local network only, never on public networks
  Get-NetFirewallRule -Group 'Minaret Staff Portal' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  $common = @{ Group = 'Minaret Staff Portal'; Direction = 'Inbound'; Action = 'Allow'; Program = $Node; RemoteAddress = 'LocalSubnet'; Profile = 'Private', 'Domain' }
  New-NetFirewallRule -DisplayName 'Minaret Staff Portal (website)' -Protocol TCP -LocalPort $HttpPort, $HttpsPort @common | Out-Null
  New-NetFirewallRule -DisplayName 'Minaret Staff Portal (name)' -Protocol UDP -LocalPort 5353 @common | Out-Null
  Write-Host '  Firewall opened for the local network.'

  # 4. On a "Public" network Windows keeps other devices out
  foreach ($n in @(Get-NetConnectionProfile | Where-Object { $_.NetworkCategory -eq 'Public' -and $_.IPv4Connectivity -ne 'Disconnected' })) {
    Write-Host ''
    Write-Host "  Windows treats the network '$($n.Name)' as Public, so phones cannot reach this computer." -ForegroundColor Yellow
    $a = Read-Host '  Is this the school''s or your own private network? Type Y or N'
    if ($a -match '^[Yy]') { Set-NetConnectionProfile -InterfaceIndex $n.InterfaceIndex -NetworkCategory Private; Write-Host '  Changed to Private.' }
  }
  Write-Host 'Done.' -ForegroundColor Green
  Start-Sleep -Seconds 2
  exit 0
} catch {
  Write-Host "Failed: $($_.Exception.Message)" -ForegroundColor Red
  Read-Host 'Press Enter to close'
  exit 1
}
