# A local update key is separate from Windows Authenticode. Never export the private key into the repository.
param([switch]$Initialize, [string]$ReleaseDir, [string]$KeyName, [switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
# The existing publisher identity is independent of the GitHub account name.
if ($CheckOnly -and $Initialize) { throw 'Choose either -CheckOnly or -Initialize' }
$localName = Join-Path $root '.tape/update-key-name.txt'
if (!$KeyName -and (Test-Path -LiteralPath $localName -PathType Leaf)) {
  $KeyName = (Get-Content -LiteralPath $localName -Raw -Encoding UTF8).Trim()
}
if (!$KeyName) { $KeyName = 'Tape-Update-v1' }
$public = Join-Path $root 'src/shared/update-key.json'
$provider = [Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider
if (![Security.Cryptography.CngKey]::Exists($keyName, $provider)) {
  if (!$Initialize -or (Test-Path -LiteralPath $public)) { throw 'Original Tape publisher key required. Cannot rotate silently.' }
  $policy = [Security.Cryptography.CngKeyCreationParameters]::new()
  $policy.Provider = $provider
  $policy.KeyUsage = [Security.Cryptography.CngKeyUsages]::Signing
  $policy.ExportPolicy = [Security.Cryptography.CngExportPolicies]::None
  $policy.Parameters.Add([Security.Cryptography.CngProperty]::new('Length', [BitConverter]::GetBytes(3072), [Security.Cryptography.CngPropertyOptions]::None))
  $key = [Security.Cryptography.CngKey]::Create([Security.Cryptography.CngAlgorithm]::Rsa, $keyName, $policy)
} else { $key = [Security.Cryptography.CngKey]::Open($keyName, $provider) }
$rsa = [Security.Cryptography.RSACng]::new($key)
try {
  $spki = [Convert]::ToBase64String($rsa.ExportSubjectPublicKeyInfo())
  if ($Initialize -and !(Test-Path -LiteralPath $public)) {
    [IO.File]::WriteAllText($public, ((@{spki=$spki}|ConvertTo-Json)+[Environment]::NewLine),[Text.UTF8Encoding]::new($false))
  }
  if ((Get-Content -LiteralPath $public -Raw|ConvertFrom-Json).spki -cne $spki) { throw 'Publisher key mismatch' }
  if ($Initialize -or $CheckOnly) { Write-Output "Publisher public key ready ($($rsa.KeySize) bits)"; return }
  $version = (Get-Content -Raw -LiteralPath (Join-Path $root 'package.json')|ConvertFrom-Json).version
  if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Expected a stable version number' }
  $name = "Tape-$version-win-x64-setup.exe"
  $file = Get-Item -LiteralPath (Join-Path $ReleaseDir $name)
  $metadata = [ordered]@{version=$version; file=$name; size=$file.Length; sha256=(Get-FileHash -LiteralPath $file.FullName).Hash.ToLowerInvariant()}
  $message = [Text.Encoding]::UTF8.GetBytes(($metadata|ConvertTo-Json -Compress))
  $signature = $rsa.SignData($message, [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)
  $result = [ordered]@{message=[Convert]::ToBase64String($message); signature=[Convert]::ToBase64String($signature)}
  [IO.File]::WriteAllText((Join-Path $ReleaseDir 'tape-update.json'), ($result|ConvertTo-Json),[Text.UTF8Encoding]::new($false))
  Write-Output "Signed update metadata for $name"
} finally { $rsa.Dispose(); $key.Dispose() }
