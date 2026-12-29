# Takes back what setup.ps1 changed. The staff data is kept.
$ErrorActionPreference = 'Continue'
$hosts = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'
$lines = @(Get-Content -LiteralPath $hosts | Where-Object { $_ -notmatch '# Minaret Staff Portal' })
Set-Content -LiteralPath $hosts -Value $lines -Encoding ASCII
Get-ChildItem Cert:\LocalMachine\Root | Where-Object { $_.Subject -like '*Minaret Staff System CA*' } | Remove-Item
Get-NetFirewallRule -Group 'Minaret Staff Portal' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
Write-Host 'The name, the certificate and the firewall rules were removed.' -ForegroundColor Green
Write-Host 'If your Wi-Fi was changed from Public to Private, change it back in Windows Settings if you wish.'
Read-Host 'Press Enter to close'
