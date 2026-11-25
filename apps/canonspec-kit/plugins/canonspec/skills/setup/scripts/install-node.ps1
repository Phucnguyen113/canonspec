# Per-user Node.js bootstrap for Windows. No admin rights, no setx.
# Run: powershell.exe -NoProfile -ExecutionPolicy Bypass -File install-node.ps1
# Writes one JSON line to stdout; messages go to stderr. Written for Windows PowerShell 5.1.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# The Node major CI tests (`node-version: 22` in .github/workflows/ci.yml); bump both together.
$NodeMajor = 22
$MinVersion = [version]'22.12.0'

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

function Send-EnvironmentChange {
  # Tell running programs (Explorer, new terminals) to reread the environment. Best effort.
  try {
    Add-Type -Namespace CanonspecWin -Name Native -MemberDefinition '[DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);'
    $res = [UIntPtr]::Zero
    # HWND_BROADCAST = 0xffff, WM_SETTINGCHANGE = 0x1A, SMTO_ABORTIFHUNG = 2, 5000 ms
    [void][CanonspecWin.Native]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$res)
  } catch { Write-Info 'Could not broadcast the Path change; open a new terminal to pick it up.' }
}

try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  # A 32-bit PowerShell on 64-bit Windows reports x86 in PROCESSOR_ARCHITECTURE; the real one is in ARCHITEW6432.
  $cpu = $env:PROCESSOR_ARCHITECTURE
  if ($env:PROCESSOR_ARCHITEW6432) { $cpu = $env:PROCESSOR_ARCHITEW6432 }
  switch ($cpu) {
    'AMD64' { $arch = 'x64' }
    'ARM64' { $arch = 'arm64' }
    default { throw "Unsupported processor architecture '$cpu'; Node needs x64 or ARM64 Windows." }
  }

  $target = Join-Path $env:LOCALAPPDATA 'Programs\nodejs'
  $marker = Join-Path $target '.canonspec-node'
  $nodeExe = Join-Path $target 'node.exe'
  $npmCli = Join-Path $target 'node_modules\npm\bin\npm-cli.js'

  $installed = $false
  $current = Get-NodeVersion $nodeExe

  if ($current -ne $null -and $current -ge $MinVersion -and (Test-Path -LiteralPath $npmCli)) {
    Write-Info "Reusing Node v$current in $target."
  } else {
    # A folder without our marker and without a working node.exe is a leftover of an interrupted run.
    if ((Test-Path -LiteralPath $target) -and -not (Test-Path -LiteralPath $marker) -and $current -ne $null) {
      throw "$target holds a Node that the Canonspec setup did not install; leaving it alone. Delete the folder and the setup skill will install its own."
    }

    Write-Info "Looking up the newest Node $NodeMajor LTS release."
    $index = Invoke-RestMethod -UseBasicParsing -Uri 'https://nodejs.org/dist/index.json'
    $pick = $null
    foreach ($entry in $index) {
      if ($entry.lts -eq $false) { continue }
      if (([string]$entry.version) -notmatch '^v(\d+\.\d+\.\d+)$') { continue }
      $v = [version]$Matches[1]
      if ($v.Major -eq $NodeMajor -and $v -ge $MinVersion) { $pick = [string]$entry.version; break }
    }
    if (-not $pick) { throw "No Node $NodeMajor LTS release of $MinVersion or newer was found on nodejs.org." }

    $zipName = "node-$pick-win-$arch.zip"
    $base = "https://nodejs.org/dist/$pick"
    $work = Join-Path ([IO.Path]::GetTempPath()) ('cn-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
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

      # Marker goes in before the move, so a folder in place is never missing it.
      Set-Content -LiteralPath (Join-Path $inner '.canonspec-node') -Value $pick -Encoding ASCII
      if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
      New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
      Move-Item -LiteralPath $inner -Destination $target
      $installed = $true
    } finally {
      Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
    }
    $current = Get-NodeVersion $nodeExe
    if ($current -eq $null) { throw "The Node installed in $target does not run." }
  }

  $npmDir = Join-Path $env:APPDATA 'npm'
  if (-not (Test-Path -LiteralPath $npmDir)) { New-Item -ItemType Directory -Path $npmDir -Force | Out-Null }

  # User PATH straight from the registry: the .NET API expands %VARS% on read and writes REG_SZ,
  # which would flatten entries like %USERPROFILE%\bin. Never setx (it truncates at 1024 characters).
  $envKey = 'HKCU:\Environment'
  $userPath = (Get-Item -LiteralPath $envKey).GetValue('Path', '', 'DoNotExpandEnvironmentNames')
  if ($userPath -eq $null) { $userPath = '' }
  $have = @{}
  foreach ($p in ($userPath -split ';')) {
    if ($p.Trim() -eq '') { continue }
    $have[(Normalize-PathEntry $p)] = $true
    $have[(Normalize-PathEntry ([Environment]::ExpandEnvironmentVariables($p)))] = $true
  }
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
    New-ItemProperty -Path $envKey -Name 'Path' -Value $newPath -PropertyType ExpandString -Force | Out-Null
    Send-EnvironmentChange
  }

  $drive = $target.Substring(0, 1).ToLowerInvariant()
  $posixDir = '/' + $drive + ($target.Substring(2) -replace '\\', '/')

  $result = [ordered]@{
    node      = $nodeExe
    nodePosix = "$posixDir/node.exe"
    npmCli    = $npmCli
    version   = "v$current"
    installed = $installed
    pathAdded = [string[]]$added.ToArray()
  }
  # PowerShell 5.1 writes stdout in the console code page, which garbles a non-ASCII user name in
  # these paths. \uXXXX escapes are plain ASCII, survive any code page, and JSON readers decode them.
  $json = ($result | ConvertTo-Json -Compress)
  $json = [regex]::Replace($json, '[^\x00-\x7F]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
  [Console]::Out.WriteLine($json)
  exit 0
} catch {
  Write-Info ([string]$_.Exception.Message)
  exit 1
}
