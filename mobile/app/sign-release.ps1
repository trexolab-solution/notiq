# Signs the phone app's release APK with your own key, and can install it.
#
#   .\mobile\app\sign-release.ps1            sign
#   .\mobile\app\sign-release.ps1 -Install   sign, then install on the connected phone
#   .\mobile\app\sign-release.ps1 -Check     only show which tools would be used; makes and signs nothing
#
# The key lives outside the project, in your user folder. The first run makes it. The password is asked by Java's own
# tools, in this window: it is not an argument, not stored, and not written to any file.
# Keep a copy of the key file and its password somewhere safe. Without them an update can't be installed over the app
# (you would remove the app, download the vault again, and set up Google sign-in for a new key).
[CmdletBinding()]
param(
    [string]$KeyFile = (Join-Path $env:USERPROFILE '.notiq-signing\notiq-phone.p12'),
    [switch]$Install,
    [switch]$Check
)
$ErrorActionPreference = 'Stop'

$app = $PSScriptRoot
$repo = (Resolve-Path (Join-Path $app '..\..')).Path
$KeyFile = [System.IO.Path]::GetFullPath($KeyFile)
if ($KeyFile.StartsWith($repo, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "The key must stay outside the project folder: $KeyFile"
}

# The SDK may have been installed from inside the Claude desktop app. Windows keeps such a packaged app's AppData
# files in the app's own folder, so a normal terminal finds them only there.
$places = @($env:ANDROID_HOME, (Join-Path $env:LOCALAPPDATA 'Android\Sdk'))
$places += @(Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Packages') -Directory -Filter 'Claude_*' -ErrorAction SilentlyContinue |
    ForEach-Object { Join-Path $_.FullName 'LocalCache\Local\Android\Sdk' })
$sdk = $places | Where-Object { $_ -and (Test-Path (Join-Path $_ 'build-tools')) } | Select-Object -First 1
if (-not $sdk) { throw "The Android SDK wasn't found. Looked in: $($places -join '; ')" }
$tools = Get-ChildItem (Join-Path $sdk 'build-tools') -Directory | Sort-Object { [version]$_.Name } | Select-Object -Last 1
$zipalign = Join-Path $tools.FullName 'zipalign.exe'
$apksigner = Join-Path $tools.FullName 'apksigner.bat'

# Android's signing tool needs Java 11 or newer; an older JAVA_HOME is passed over.
function Test-NewJava($folder) {
    if (-not $folder -or -not (Test-Path (Join-Path $folder 'bin\keytool.exe'))) { return $false }
    $release = Join-Path $folder 'release'
    if (-not (Test-Path $release)) { return $false }
    $found = Select-String -Path $release -Pattern '^JAVA_VERSION="(\d+)' | Select-Object -First 1
    return [bool]$found -and [int]$found.Matches[0].Groups[1].Value -ge 11
}
$javas = @($env:JAVA_HOME, [Environment]::GetEnvironmentVariable('JAVA_HOME', 'User'))
$javas += @(Get-ChildItem (Join-Path $env:ProgramFiles '*\jdk*') -Directory -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
$java = $javas | Where-Object { Test-NewJava $_ } | Select-Object -First 1
if (-not $java) { throw 'Java 11 or newer (a JDK) was not found.' }
$env:JAVA_HOME = $java
$keytool = Join-Path $java 'bin\keytool.exe'

if ($Check) {
    Write-Host "SDK:       $sdk"
    Write-Host "Tools:     $($tools.Name)"
    Write-Host "Java:      $java"
    Write-Host "Key file:  $KeyFile (exists: $(Test-Path $KeyFile))"
    return
}

$outputs = Join-Path $app 'src-tauri\gen\android\app\build\outputs\apk\universal\release'
$unsigned = Join-Path $outputs 'app-universal-release-unsigned.apk'
$aligned = Join-Path $outputs 'notiq-aligned.apk'
$signed = Join-Path $outputs 'notiq-release.apk'
if (-not (Test-Path $unsigned)) { throw "No release APK yet. Build it first: $unsigned" }

if (-not (Test-Path $KeyFile)) {
    Write-Host "No signing key yet. Making one now: $KeyFile"
    Write-Host 'Choose a long password and type it when asked (nothing shows while you type).'
    New-Item -ItemType Directory -Force (Split-Path $KeyFile) | Out-Null
    & $keytool -genkeypair -keystore $KeyFile -storetype PKCS12 -alias notiq -keyalg RSA -keysize 4096 -validity 10000 -dname 'CN=Notiq phone app'
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $KeyFile)) { throw 'The key was not made.' }
}

& $zipalign -f -p 4 $unsigned $aligned
if ($LASTEXITCODE -ne 0) { throw 'zipalign failed.' }
Write-Host 'Type the key password:'
& $apksigner sign --ks $KeyFile --ks-key-alias notiq --out $signed $aligned
if ($LASTEXITCODE -ne 0) { throw 'Signing failed (a wrong password ends here too).' }
Remove-Item $aligned

$certificate = & $apksigner verify --print-certs $signed
if ($LASTEXITCODE -ne 0) { throw 'The signed APK did not verify.' }
$line = $certificate | Where-Object { $_ -match 'SHA-1 digest' } | Select-Object -First 1
$sha1 = (($line -split ':')[-1].Trim().ToUpper() -replace '(..)(?!$)', '$1:')

Write-Host ''
Write-Host "Signed: $signed"
Write-Host 'For Google Cloud (Credentials, Create credentials, OAuth client ID, Android):'
Write-Host '  Package name: com.trexolab.notiq.vault'
Write-Host "  SHA-1:        $sha1"

if ($Install) {
    $adb = Join-Path $sdk 'platform-tools\adb.exe'
    $result = (& $adb install -r $signed) -join "`n"
    Write-Host $result
    if ($result -notmatch 'Success') {
        Write-Host ''
        Write-Host 'If it says INSTALL_FAILED_UPDATE_INCOMPATIBLE, the test build (signed with another key) is still on the phone.'
        Write-Host 'Removing it deletes that app''s data on the phone: its vault copy, settings and fingerprint setup.'
        Write-Host 'Google Drive and your PCs are not touched. To remove it, then run this script again:'
        Write-Host "  & `"$adb`" uninstall com.trexolab.notiq.vault"
        exit 1
    }
}
