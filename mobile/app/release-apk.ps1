# Builds the phone app on this PC, signs it with your own key, and (with -Upload) puts the APK on the GitHub release of
# the same version. The key never leaves this PC: GitHub only receives the finished, signed file.
#
#   .\mobile\app\release-apk.ps1             build and sign
#   .\mobile\app\release-apk.ps1 -Upload     also add the APK to release v<version>
#   .\mobile\app\release-apk.ps1 -Check      only show what would be used; builds and signs nothing
#
# The password is asked by sign-release.ps1 (Java's own prompt). With -Upload, the phone app's code must be exactly
# what the release's tag holds, so the file offered for download matches the published source.
# The APK is for 64-bit ARM phones (arm64-v8a).
[CmdletBinding()]
param(
    [switch]$Upload,
    [switch]$Check
)
$ErrorActionPreference = 'Stop'

$app = $PSScriptRoot
$repo = (Resolve-Path (Join-Path $app '..\..')).Path
$version = (Get-Content (Join-Path $app 'src-tauri\tauri.conf.json') -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw "Unexpected version in tauri.conf.json: $version" }
$tag = "v$version"

# As in sign-release.ps1: an SDK installed from inside the Claude desktop app is only visible in that app's own folder.
$places = @($env:ANDROID_HOME, (Join-Path $env:LOCALAPPDATA 'Android\Sdk'))
$places += @(Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Packages') -Directory -Filter 'Claude_*' -ErrorAction SilentlyContinue |
    ForEach-Object { Join-Path $_.FullName 'LocalCache\Local\Android\Sdk' })
$sdk = $places | Where-Object { $_ -and (Test-Path (Join-Path $_ 'build-tools')) } | Select-Object -First 1
if (-not $sdk) { throw "The Android SDK wasn't found. Looked in: $($places -join '; ')" }
$ndk = Get-ChildItem (Join-Path $sdk 'ndk') -Directory -ErrorAction SilentlyContinue | Sort-Object { [version]$_.Name } | Select-Object -Last 1
if (-not $ndk) { throw 'The Android NDK was not found in the SDK.' }

$javas = @($env:JAVA_HOME, [Environment]::GetEnvironmentVariable('JAVA_HOME', 'User'))
$javas += @(Get-ChildItem (Join-Path $env:ProgramFiles '*\jdk*') -Directory -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
$java = $javas | Where-Object {
    $_ -and (Test-Path (Join-Path $_ 'release')) -and
    ((Select-String -Path (Join-Path $_ 'release') -Pattern '^JAVA_VERSION="(\d+)' | Select-Object -First 1).Matches.Groups[1].Value -as [int]) -ge 17
} | Select-Object -First 1
if (-not $java) { throw 'Java 17 or newer (a JDK) was not found.' }

$cli = Join-Path $repo 'node_modules\@tauri-apps\cli\tauri.js'
if (-not (Test-Path $cli)) { throw 'Run "bun install" in the project first.' }

if ($Check) {
    Write-Host "Version:  $version (tag $tag)"
    Write-Host "SDK:      $sdk"
    Write-Host "NDK:      $($ndk.Name)"
    Write-Host "Java:     $java"
    return
}

if ($Upload) {
    # Checked before the long build.
    if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { throw 'The GitHub CLI (gh) is needed for -Upload.' }
    git -C $repo rev-parse -q --verify "refs/tags/$tag" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "There is no tag $tag. Release that version first, then upload its APK." }
    git -C $repo diff --quiet $tag -- mobile
    if ($LASTEXITCODE -ne 0) { throw "The phone app's code differs from $tag. Release a new version first, so the APK matches its source." }
    if (git -C $repo ls-files --others --exclude-standard -- mobile) { throw 'There are new, uncommitted files under mobile/.' }
    gh release view $tag --json tagName | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "There is no GitHub release for $tag." }
}

$env:ANDROID_HOME = $sdk
$env:NDK_HOME = $ndk.FullName
$env:JAVA_HOME = $java

$apk = Join-Path $app 'src-tauri\gen\android\app\build\outputs\apk\universal\release'
$unsigned = Join-Path $apk 'app-universal-release-unsigned.apk'
$signed = Join-Path $apk 'notiq-release.apk'
# Nothing older may be mistaken for this build.
Remove-Item $unsigned, $signed -ErrorAction SilentlyContinue

Push-Location $app
try {
    node $cli android build --apk --target aarch64 --ignore-version-mismatches
    if ($LASTEXITCODE -ne 0) { throw 'The build failed.' }
} finally {
    Pop-Location
}
if (-not (Test-Path $unsigned)) { throw "The build made no APK: $unsigned" }

& (Join-Path $app 'sign-release.ps1')
if (-not (Test-Path $signed)) { throw 'The APK was not signed.' }

$named = Join-Path $apk "Notiq_${version}_android-arm64.apk"
Copy-Item $signed $named -Force
Write-Host ''
Write-Host "Ready: $named"

if ($Upload) {
    Write-Host "This puts the file on the public release $tag."
    if ((Read-Host 'Type yes to upload') -ne 'yes') { Write-Host 'Not uploaded.'; return }
    gh release upload $tag $named --clobber
    if ($LASTEXITCODE -ne 0) { throw 'The upload failed.' }
    Write-Host "Uploaded to release $tag."
}
