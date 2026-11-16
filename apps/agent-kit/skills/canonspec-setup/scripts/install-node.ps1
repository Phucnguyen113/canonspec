# Per-user Node.js bootstrap for Windows. No admin rights, no setx.
# Run: powershell.exe -NoProfile -ExecutionPolicy Bypass -File install-node.ps1
# Writes one JSON line to stdout; messages go to stderr. Written for Windows PowerShell 5.1.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Write-Info([string]$msg) { [Console]::Error.WriteLine($msg) }

function Get-NodeVersion([string]$exe) {
  # Returns a [version] for the given node.exe, or $null when it is missing or does not run.
  if (-not (Test-Path -LiteralPath $exe)) { return $null }
  try {
    $out = (& $exe --version 2>$null | Select-Object -First 1)
    if ($out -and ([string]$out).Trim() -match '^v(\d+\.\d+\.\d+)') { return [version]$Matches[1] }
  } catch { }
  return $null
}

function Normalize-PathEntry([string]$p) { return $p.Trim().TrimEnd('\').ToLowerInvariant() }

try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $minVersion = [version]'22.12.0'

  switch ($env:PROCESSOR_ARCHITECTURE) {
    'AMD64' { $arch = 'x64' }
    'ARM64' { $arch = 'arm64' }
    default { throw "Unsupported processor architecture '$($env:PROCESSOR_ARCHITECTURE)'; Node needs x64 or ARM64 Windows." }
  }

  $target = Join-Path $env:LOCALAPPDATA 'Programs\nodejs'
  $marker = Join-Path $target '.canonspec-node'
  $nodeExe = Join-Path $target 'node.exe'

  $installed = $false
  $current = Get-NodeVersion $nodeExe

  if ($current -ne $null -and $current -ge $minVersion) {
    Write-Info "Reusing Node v$current in $target."
  } else {
    if ((Test-Path -LiteralPath $target) -and -not (Test-Path -LiteralPath $marker)) {
      throw "$target holds a Node that canonspec-setup did not install; leaving it alone."
    }

    Write-Info 'Looking up the newest Node 22 LTS release.'
    $index = Invoke-RestMethod -UseBasicParsing -Uri 'https://nodejs.org/dist/index.json'
    $pick = $null
    foreach ($entry in $index) {
      if ($entry.lts -eq $false) { continue }
      if (([string]$entry.version) -notmatch '^v(\d+\.\d+\.\d+)$') { continue }
      $v = [version]$Matches[1]
      if ($v.Major -eq 22 -and $v -ge $minVersion) { $pick = [string]$entry.version; break }
    }
    if (-not $pick) { throw 'No Node 22 LTS release of 22.12.0 or newer was found on nodejs.org.' }

    $zipName = "node-$pick-win-$arch.zip"
    $base = "https://nodejs.org/dist/$pick"
    $work = Join-Path ([IO.Path]::GetTempPath()) ('canonspec-node-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $work | Out-Null
    try {
      $zipPath = Join-Path $work $zipName
      $sumsPath = Join-Path $work 'SHASUMS256.txt'
      Write-Info "Downloading $zipName."
      Invoke-WebRequest -UseBasicParsing -Uri "$base/$zipName" -OutFile $zipPath
      Invoke-WebRequest -UseBasicParsing -Uri "$base/SHASUMS256.txt" -OutFile $sumsPath

      $expected = $null
      foreach ($line in (Get-Content -LiteralPath $sumsPath)) {
        if ($line -match '^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$' -and $Matches[2] -eq $zipName) { $expected = $Matches[1]; break }
      }
      if (-not $expected) { throw "SHASUMS256.txt has no checksum for $zipName." }
      $actual = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash
      if ($actual -ne $expected.ToUpperInvariant()) { throw "The SHA-256 of $zipName does not match nodejs.org's SHASUMS256.txt; nothing was changed." }

      $extract = Join-Path $work 'extract'
      Expand-Archive -LiteralPath $zipPath -DestinationPath $extract -Force
      $inner = Join-Path $extract "node-$pick-win-$arch"
      if (-not (Test-Path -LiteralPath (Join-Path $inner 'node.exe'))) { throw "The downloaded archive has no node.exe in node-$pick-win-$arch." }

      if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
      New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
      Move-Item -LiteralPath $inner -Destination $target
      Set-Content -LiteralPath $marker -Value $pick -Encoding ASCII
      $installed = $true
    } finally {
      Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
    }
    $current = Get-NodeVersion $nodeExe
    if ($current -eq $null) { throw "The Node installed in $target does not run." }
  }

  $npmDir = Join-Path $env:APPDATA 'npm'
  if (-not (Test-Path -LiteralPath $npmDir)) { New-Item -ItemType Directory -Path $npmDir -Force | Out-Null }

  # User PATH only, through the .NET API: never setx (it truncates at 1024 characters).
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if ($userPath -eq $null) { $userPath = '' }
  $have = @{}
  foreach ($p in ($userPath -split ';')) { if ($p.Trim() -ne '') { $have[(Normalize-PathEntry $p)] = $true } }
  $added = New-Object System.Collections.Generic.List[string]
  foreach ($want in @($target, $npmDir)) {
    $key = Normalize-PathEntry $want
    if (-not $have.ContainsKey($key)) {
      $have[$key] = $true
      $added.Add($want)
    }
  }
  if ($added.Count -gt 0) {
    $newPath = $userPath.TrimEnd(';')
    foreach ($a in $added) { if ($newPath -eq '') { $newPath = $a } else { $newPath = $newPath + ';' + $a } }
    [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
  }

  $drive = $target.Substring(0, 1).ToLowerInvariant()
  $posixDir = '/' + $drive + ($target.Substring(2) -replace '\\', '/')

  $result = [ordered]@{
    node      = $nodeExe
    nodePosix = "$posixDir/node.exe"
    npmCli    = (Join-Path $target 'node_modules\npm\bin\npm-cli.js')
    version   = "v$current"
    installed = $installed
    pathAdded = [string[]]$added.ToArray()
  }
  [Console]::Out.WriteLine(($result | ConvertTo-Json -Compress))
  exit 0
} catch {
  Write-Info ([string]$_.Exception.Message)
  exit 1
}
