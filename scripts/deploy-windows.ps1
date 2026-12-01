[CmdletBinding()]
param(
    [string]$Dest = $env:USAGE_HUD_DEST,
    [ValidateSet('en', 'zh-CN', 'pt-BR')][string]$Lang,
    [string]$NodeBin = $env:NODE_BIN,
    [string]$NodeZip,
    [switch]$InstallNode,
    [switch]$UsePathNode,
    [switch]$Backup,
    [switch]$NoVerify,
    [switch]$Check,
    [switch]$Uninstall,
    [switch]$PurgeNode,
    [switch]$Help
)

$ErrorActionPreference = 'Stop'
if ($Help) {
    @'
AGY UsageHUD - Windows per-user deployment

Usage: sync.bat [-Lang zh-CN] [-Backup] [-Dest <dir>]
       sync.bat -Check [-Dest <dir>]
       sync.bat -Uninstall [-Dest <dir>] [-PurgeNode]

Install options:
  -Lang <locale>    en, zh-CN or pt-BR
  -Backup           Keep a copy of the previous installation
  -Dest <dir>       Override %USERPROFILE%\.gemini\config\plugins\usage-hud
  -NodeBin <file>   Use a specific Node.js 22+ executable
  -NodeZip <file>   Install Node.js from a local official Windows ZIP
  -InstallNode     Download and refresh portable Node.js
  -UsePathNode     Keep 'node' in deployed manifests
  -NoVerify        Skip the installation smoke test

Environment: USAGE_HUD_DEST, USAGE_HUD_NODE_DIR, NODE_BIN, NODE_VERSION, NODE_MIRROR
Node.js 22 LTS is downloaded to the current user's profile if needed.
'@
    exit 0
}

function Get-NodeVersion([string]$File) {
    if ($File -and (Test-Path -LiteralPath $File -PathType Leaf)) {
        $version = & $File --version 2>$null
        if ($LASTEXITCODE -eq 0 -and "$version" -match '^v(\d+)\.') {
            if ([int]$Matches[1] -ge 22) { return "$version" }
        }
    }
}

function Install-UserNode {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $work = Join-Path ([IO.Path]::GetTempPath()) ('agy-usage-hud-node-' + [Guid]::NewGuid())
    [void][IO.Directory]::CreateDirectory($work)
    try {
        if ($NodeZip) {
            $archive = (Get-Item -LiteralPath $NodeZip).FullName
        } else {
            $machine = $env:PROCESSOR_ARCHITEW6432
            if (!$machine) { $machine = $env:PROCESSOR_ARCHITECTURE }
            $arch = @{ AMD64 = 'x64'; ARM64 = 'arm64'; x86 = 'x86' }[$machine]
            if (!$arch) { throw "Unsupported Windows architecture: $machine" }

            $release = $env:NODE_VERSION
            if (!$release) { $release = 'latest-v22.x' }
            if ($release -ne 'latest-v22.x' -and $release -notmatch '^v\d+\.\d+\.\d+$') {
                throw 'NODE_VERSION must be a Node.js release such as v22.22.2.'
            }
            $mirror = $env:NODE_MIRROR
            if (!$mirror) { $mirror = 'https://nodejs.org/dist' }
            $mirror = $mirror.TrimEnd('/')
            $checksums = Join-Path $work 'SHASUMS256.txt'
            Write-Host "[AGY UsageHUD] Downloading portable Node.js ($arch)..."
            Invoke-WebRequest -UseBasicParsing -TimeoutSec 90 -Uri "$mirror/$release/SHASUMS256.txt" -OutFile $checksums
            $match = [regex]::Match((Get-Content -LiteralPath $checksums -Raw),
                "(?m)^([a-fA-F0-9]{64})[ \t]+(node-(v\d+\.\d+\.\d+)-win-$arch\.zip)\r?$")
            if (!$match.Success) { throw "Node.js checksums do not list a Windows $arch ZIP." }
            $name = $match.Groups[2].Value
            $archive = Join-Path $work $name
            Invoke-WebRequest -UseBasicParsing -TimeoutSec 180 -Uri "$mirror/$($match.Groups[3].Value)/$name" -OutFile $archive
            $sha = [Security.Cryptography.SHA256]::Create()
            try {
                $stream = [IO.File]::OpenRead($archive)
                try {
                    $actualHash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '')
                } finally {
                    $stream.Dispose()
                }
            } finally {
                $sha.Dispose()
            }
            if ($actualHash -ne $match.Groups[1].Value) {
                throw 'Node.js archive SHA-256 check failed.'
            }
        }

        $candidate = Join-Path $work 'node.exe'
        $zip = [IO.Compression.ZipFile]::OpenRead($archive)
        try {
            $entries = @($zip.Entries | Where-Object { $_.FullName -cmatch '^node-v\d+\.\d+\.\d+-win-(x86|x64|arm64)/node\.exe$' })
            if ($entries.Count -ne 1) { throw 'Expected an official Node.js Windows ZIP containing node.exe.' }
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entries[0], $candidate)
        } finally {
            $zip.Dispose()
        }
        if (!(Get-NodeVersion $candidate)) { throw 'The ZIP must contain Node.js 22+ for this Windows architecture.' }

        if ((Test-Path -LiteralPath $managedNode) -and !(Test-Path -LiteralPath $nodeMarker -PathType Leaf)) {
            throw "An unmanaged node.exe already exists at $managedNode. Use -NodeBin or set USAGE_HUD_NODE_DIR."
        }
        [void][IO.Directory]::CreateDirectory($nodeDir)
        $staging = Join-Path $nodeDir ("node-$([Guid]::NewGuid()).tmp")
        $previous = "$staging.previous"
        try {
            [IO.File]::Copy($candidate, $staging)
            if (Test-Path -LiteralPath $managedNode) {
                [IO.File]::Replace($staging, $managedNode, $previous)
            } else {
                [IO.File]::Move($staging, $managedNode)
            }
            [IO.File]::WriteAllText($nodeMarker, 'AGY UsageHUD portable Node.js')
        } finally {
            [IO.File]::Delete($staging)
            [IO.File]::Delete($previous)
        }
        return $managedNode
    } finally {
        [IO.Directory]::Delete($work, $true)
    }
}

try {
    if ($Check -and $Uninstall) { throw 'Choose either -Check or -Uninstall.' }
    if ($PurgeNode -and !$Uninstall) { throw '-PurgeNode requires -Uninstall.' }
    if (($Check -or $Uninstall) -and ($InstallNode -or $NodeZip)) {
        throw 'Node.js installation options require an install or update.'
    }
    if (!$Dest) { $Dest = Join-Path $env:USERPROFILE '.gemini\config\plugins\usage-hud' }
    $Dest = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Dest)
    $nodeDir = $env:USAGE_HUD_NODE_DIR
    if (!$nodeDir) { $nodeDir = Join-Path $env:LOCALAPPDATA 'agy-usage-hud\node' }
    $nodeDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($nodeDir)
    $managedNode = Join-Path $nodeDir 'node.exe'
    $nodeMarker = Join-Path $nodeDir '.agy-usage-hud-node'

    if ($Uninstall -and !(Test-Path -LiteralPath $Dest)) {
        Write-Host "[AGY UsageHUD] UsageHUD is not installed at $Dest."
    } else {
        if ($InstallNode -or $NodeZip) {
            $node = Install-UserNode
        } elseif ($NodeBin) {
            $node = (Get-Item -LiteralPath $NodeBin).FullName
            if (!(Get-NodeVersion $node)) { throw "Node.js 22+ required: $NodeBin" }
        } else {
            $candidates = @(Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue |
                Select-Object -ExpandProperty Source)
            $candidates += $managedNode
            $node = $candidates | Where-Object { Get-NodeVersion $_ } | Select-Object -First 1
            if (!$node) {
                if ($Check -or $Uninstall) { throw 'Node.js 22+ unavailable. Use -NodeBin to specify an existing executable.' }
                $node = Install-UserNode
            }
        }
        $arguments = @('--dest', $Dest)
        if ($Lang) { $arguments += @('--lang', $Lang) }
        if ($UsePathNode) { $arguments += '--use-path-node' }
        if ($Backup) { $arguments += '--backup' }
        if ($NoVerify) { $arguments += '--no-verify' }
        if ($Check) { $arguments += '--check' }
        if ($Uninstall) { $arguments += '--uninstall' }
        & $node (Join-Path $PSScriptRoot 'deploy-plugin.mjs') @arguments
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
    if ($PurgeNode -and (Test-Path -LiteralPath $nodeMarker -PathType Leaf)) {
        [IO.File]::Delete($managedNode)
        [IO.File]::Delete($nodeMarker)
        Write-Host "[AGY UsageHUD] Removed portable Node.js from $nodeDir."
    }
} catch {
    [Console]::Error.WriteLine("[AGY UsageHUD] $($_.Exception.Message)")
    exit 1
}
