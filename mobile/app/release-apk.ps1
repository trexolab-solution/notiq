# Builds the phone app on this PC, signs it with your own key, and (with -Upload) puts the APK on the GitHub release of
# the same version. The key never leaves this PC: GitHub only receives the finished, signed file.
#
#   .\mobile\app\release-apk.ps1             build and sign
#   .\mobile\app\release-apk.ps1 -Upload     also add the APK to release v<version>
#   .\mobile\app\release-apk.ps1 -Check      only show what would be used; builds and signs nothing
#
# The password is asked by sign-release.ps1 (Java's own prompt). With -Upload, this folder must be exactly the
# release's tag (the same one GitHub has) with nothing uncommitted: the app is built from files in several folders, and
# the file offered for download must match the published source. The signature is checked against your key's too.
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
# The SHA-1 of your signing certificate (public: it is also what Google Cloud is told). An APK signed with any other
# key would not install over the app people have.
$expectedSha1 = 'DF:D1:C3:21:0B:0B:40:5B:91:18:31:25:26:54:2B:BE:64:0E:4F:AC'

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
    $tagged = git -C $repo rev-parse -q --verify "refs/tags/$tag^{commit}"
    if ($LASTEXITCODE -ne 0) { throw "There is no tag $tag. Release that version first, then upload its APK." }
    if ((git -C $repo rev-parse HEAD) -ne $tagged) { throw "This folder is not at $tag. Release a new version first (or check that tag out), so the APK matches its source." }
    if (git -C $repo status --porcelain) { throw 'There are uncommitted or new files. The APK must be built from exactly the tagged source.' }
    $published = @(git -C $repo ls-remote origin "refs/tags/$tag" "refs/tags/$tag^{}")
    if ($LASTEXITCODE -ne 0 -or -not ($published | Where-Object { $_.StartsWith($tagged) })) { throw "GitHub's tag $tag is missing or is not this commit." }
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

$tools = Get-ChildItem (Join-Path $sdk 'build-tools') -Directory | Sort-Object { [version]$_.Name } | Select-Object -Last 1
$certificate = & (Join-Path $tools.FullName 'apksigner.bat') verify --print-certs $signed
$line = $certificate | Where-Object { $_ -match 'SHA-1 digest' } | Select-Object -First 1
$sha1 = (("$line" -split ':')[-1].Trim().ToUpper() -replace '(..)(?!$)', '$1:')
if ($sha1 -ne $expectedSha1) { throw "This APK is signed with a different key ($sha1). Use your own signing key; it is not uploaded." }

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

    # The same file again, under one fixed name on the permanent "android" release, so the link in the site, the
    # README and the in-app Guide always gives the newest app. Its SHA-256 goes beside it, for checking the download.
    $fixed = Join-Path $apk 'Notiq-android.apk'
    Copy-Item $signed $fixed -Force
    $hash = (Get-FileHash $fixed -Algorithm SHA256).Hash.ToLower()
    $sumFile = Join-Path $apk 'Notiq-android.apk.sha256'
    Set-Content -Path $sumFile -Value "$hash  Notiq-android.apk" -Encoding ascii
    gh release view android --json tagName 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) {
        gh release create android --title 'Notiq for Android (newest)' --latest=false --notes "The newest Notiq phone app, always at the same link: Notiq-android.apk (64-bit Android). Notiq-android.apk.sha256 is its SHA-256. This release is replaced by each new version; every version's own file is on its release page."
        if ($LASTEXITCODE -ne 0) { throw 'Could not create the "android" release.' }
    }
    gh release upload android $fixed $sumFile --clobber
    if ($LASTEXITCODE -ne 0) { throw 'The upload to the "android" release failed.' }
    gh release edit android --notes "The newest Notiq phone app: version $version. Always at the same link: Notiq-android.apk (64-bit Android). SHA-256: $hash"
    Write-Host "Newest app (version $version) is now at the 'android' release. SHA-256: $hash"
}
