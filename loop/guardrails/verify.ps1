$ErrorActionPreference = 'Stop'

$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Push-Location $root
try {
  Write-Host '== tests =='
  npm test
  if ($LASTEXITCODE -ne 0) { throw "npm test failed with exit code $LASTEXITCODE" }

  Write-Host '== renderer build =='
  npm run build:renderer
  if ($LASTEXITCODE -ne 0) { throw "renderer build failed with exit code $LASTEXITCODE" }

  Write-Host '== screenshots =='
  $screenshots = @(
    'promo/product-screens/cozy-compact-focus.png',
    'promo/product-screens/cozy-expanded-tasks.png',
    'promo/product-screens/cozy-progress-heatmap.png',
    'promo/product-screens/cozy-settings-phone-sync.png',
    'promo/product-screens/monochrome-expanded-tasks.png',
    'promo/product-screens/bold-compact-focus.png',
    'promo/product-screens/bold-expanded-tasks.png',
    'promo/product-screens/bold-settings-theme.png'
  )
  foreach ($file in $screenshots) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing screenshot: $file" }
    if ((Get-Item -LiteralPath $file).Length -lt 10000) { throw "Screenshot is unexpectedly small: $file" }
  }

  Write-Host '== platform-reference scan =='
  $matches = & rg -n -i '\b(ios|iphone|activitykit|widgetkit)\b|dynamic island|apple-mobile|nssupportsliveactivities' README.md docs src package.json package-lock.json 2>$null
  $scanExit = $LASTEXITCODE
  if ($scanExit -eq 0) { throw "Forbidden platform reference found:`n$($matches -join [Environment]::NewLine)" }
  if ($scanExit -gt 1) { throw "Reference scan failed with exit code $scanExit" }
  if (Test-Path -LiteralPath 'docs/iphone-sync.md') { throw 'Old iPhone guide still exists' }

  Write-Host '== whitespace =='
  git diff --check
  if ($LASTEXITCODE -ne 0) { throw 'git diff --check failed' }

  Write-Host 'release gate passed'
}
finally {
  Pop-Location
}
