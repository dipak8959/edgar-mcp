# One-shot installer: builds edgar-mcp and registers it in Claude Desktop (Windows).
# Usage (PowerShell):  .\setup-windows.ps1 -UserAgent "Your Name you@example.com"
param(
  [Parameter(Mandatory=$true)][string]$UserAgent,
  [string]$Dir = "$HOME\edgar-mcp",
  [string]$Branch = "claude/confident-archimedes-4zednd"
)
$ErrorActionPreference = "Stop"
if ($UserAgent -notmatch "@") { throw "UserAgent must contain your email (SEC requirement)." }
foreach ($t in "node","git","npm") { if (-not (Get-Command $t -ErrorAction SilentlyContinue)) { throw "$t not found. Install Node.js 20+ and Git, then reopen PowerShell." } }

if (Test-Path "$Dir\.git") { git -C $Dir fetch origin; git -C $Dir checkout $Branch; git -C $Dir pull }
else { git clone https://github.com/dipak8959/edgar-mcp.git $Dir; git -C $Dir checkout $Branch }
Push-Location $Dir; npm install; npm run build; Pop-Location

$cfgPath = "$env:APPDATA\Claude\claude_desktop_config.json"
New-Item -ItemType Directory -Force (Split-Path $cfgPath) | Out-Null
$cfg = if (Test-Path $cfgPath) { Get-Content $cfgPath -Raw | ConvertFrom-Json } else { [pscustomobject]@{} }
if (-not $cfg.PSObject.Properties["mcpServers"]) { $cfg | Add-Member mcpServers ([pscustomobject]@{}) }
$entry = [pscustomobject]@{ command="node"; args=@("$Dir\dist\stdio.js"); env=[pscustomobject]@{ EDGAR_USER_AGENT=$UserAgent } }
$cfg.mcpServers | Add-Member -Force edgar $entry
$cfg | ConvertTo-Json -Depth 10 | Set-Content $cfgPath -Encoding UTF8
Write-Host "Done. Fully quit Claude Desktop (tray icon) and reopen it. Tools: search_company, list_filings, get_filing_text, get_financials, get_concept, full_text_search."
