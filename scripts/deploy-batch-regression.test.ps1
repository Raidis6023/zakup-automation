$ErrorActionPreference = 'Stop'
$source = Get-Content (Join-Path $PSScriptRoot '..\deploy.bat') -Raw
$parts = [regex]::Split($source, '(?m)^# PANDA_POWERSHELL\r?$')
if ($parts.Count -ne 2) { throw 'Launcher delimiter broken.' }
$script = $parts[1] -replace '(?m)^exit \(Invoke-PandaDeployment\)\r?$', ''
. ([scriptblock]::Create($script))

$script:sha = 'a' * 40
$script:case = 'success'
$script:mainReads = 0

function Get-GitHubJson($Path) {
    if ($Path -ceq '/commits/main') {
        $script:mainReads++
        if ($script:case -eq 'moved' -and $script:mainReads -gt 1) { return @{ sha = 'b' * 40 } }
        if ($script:case -eq 'badsha') { return @{ sha = 'main' } }
        return @{ sha = $script:sha }
    }
    if ($Path -cmatch '^/actions/workflows/(panda-deployment|main-typecheck)\.yml/runs\?branch=main&event=push&head_sha=([a-f0-9]{40})&per_page=1$') {
        if ($Matches[2] -cne $script:sha) { throw 'Wrong SHA in query' }
        $workflow = $Matches[1]
        if ($script:case -eq 'missing') { return @{ workflow_runs = @() } }
        if ($script:case -eq 'network') { throw 'API unavailable' }
        $run = @{ head_sha = $script:sha; head_branch = 'main'; event = 'push'; head_repository = @{full_name = 'Raidis6023/zakup-automation'}; status = 'completed'; conclusion = 'success'; id = 100; run_attempt = 1 }
        if ($workflow -eq 'main-typecheck') { $run.id = 200 }
        switch ($script:case) {
            'wrongsha' { $run.head_sha = 'b' * 40 }
            'wrongbranch' { $run.head_branch = 'other' }
            'pr' { $run.event = 'pull_request' }
            'fork' { $run.head_repository.full_name = 'other/zakup-automation' }
            'pending' { $run.status = 'in_progress' }
            'failed' { $run.conclusion = 'failure' }
            'badattempt' { $run.run_attempt = 0 }
        }
        return @{ workflow_runs = @($run) }
    }
    if ($Path -cmatch '^/actions/runs/(100|200)/attempts/1/jobs\?per_page=100$') {
        $names = if ($Matches[1] -eq '100') { @('docker-release','windows-launcher') } else { @('typecheck') }
        $jobs = @($names | ForEach-Object { @{name = $_; status = 'completed'; conclusion = 'success'} })
        if ($script:case -eq 'skippedjob') { $jobs[0].conclusion = 'skipped' }
        if ($script:case -eq 'missingjob') { $jobs[0].name = 'unexpected' }
        if ($script:case -eq 'duplicatejob') { $jobs += $jobs[0] }
        $count = $jobs.Count
        if ($script:case -eq 'partialjobs') { $count++ }
        return @{ jobs = $jobs; total_count = $count }
    }
    throw "Unexpected API request: $Path"
}

if ((Get-CheckedRelease) -cne $script:sha) { throw 'Success case failed.' }
foreach ($scenario in @('moved','badsha','missing','network','wrongsha','wrongbranch','pr','fork','pending','failed','badattempt','skippedjob','missingjob','duplicatejob','partialjobs')) {
    $script:case = $scenario
    $script:mainReads = 0
    $denied = $false
    try { Get-CheckedRelease | Out-Null } catch { $denied = $true }
    if (-not $denied) { throw "Unexpected acceptance: $scenario" }
    Write-Host "PASS: denied $scenario"
}
Write-Host 'PASS: all release gate cases'


# Real Windows first-run test in an isolated profile. No SSH or GitHub network calls.
$oldLocalAppData = $env:LOCALAPPDATA
$testRoot = Join-Path ([IO.Path]::GetTempPath()) ('Panda launcher test ' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $testRoot | Out-Null
try {
    $launcher = Join-Path $testRoot 'deploy.bat'
    Copy-Item (Join-Path $PSScriptRoot '..\deploy.bat') $launcher
    $env:LOCALAPPDATA = Join-Path $testRoot 'app data'
    $process = Start-Process -FilePath $env:ComSpec -ArgumentList ('/d /c call "' + $launcher + '" < nul') -NoNewWindow -Wait -PassThru
    if ($process.ExitCode -ne 10) { throw "First launch failed: $($process.ExitCode)" }
    $key = Join-Path $env:LOCALAPPDATA 'PandaDeploy\id_ed25519'
    $pub = $key + '.pub'
    if (-not (Test-Path -LiteralPath $key -PathType Leaf) -or -not (Test-Path -LiteralPath $pub -PathType Leaf)) { throw 'First launch did not create its dedicated key.' }
    $keygen = Join-Path $env:SystemRoot 'System32\OpenSSH\ssh-keygen.exe'
    $public = (Get-Content -LiteralPath $pub -Raw).Trim()
    if ($public -notmatch '^ssh-ed25519 [A-Za-z0-9+/=]+ panda-deploy$') { throw 'Invalid generated public key.' }
    $before = (Get-FileHash -LiteralPath $key -Algorithm SHA256).Hash
    $fingerprintLine = & $keygen -lf $pub -E sha256
    if ($LASTEXITCODE -ne 0 -or $fingerprintLine -cnotmatch '^256 (SHA256:[A-Za-z0-9+/]{43}) ') { throw 'Cannot read test fingerprint.' }
    $script:expectedFingerprint = $Matches[1]
    $script:scanLine = 'mpvm.gctitan.net ' + (($public -split ' ')[0..1] -join ' ')
    function Test-Keyscan {
        $global:LASTEXITCODE = 0
        $script:scanLine
    }
    function Read-Host { $script:providedFingerprint }
    $known = Join-Path $testRoot 'known_hosts'
    $script:providedFingerprint = 'SHA256:' + ('A' * 43)
    $denied = $false
    try { Initialize-HostTrust 'Test-Keyscan' $keygen $known } catch { $denied = $true }
    if (-not $denied -or (Test-Path -LiteralPath $known)) { throw 'Host fingerprint mismatch accepted.' }
    $script:providedFingerprint = $script:expectedFingerprint
    Initialize-HostTrust 'Test-Keyscan' $keygen $known
    if ((Get-Content -LiteralPath $known -Raw).Trim() -cne $script:scanLine) { throw 'Unexpected pinned host key.' }
    if ((Get-FileHash -LiteralPath $key -Algorithm SHA256).Hash -cne $before) { throw 'Private key unexpectedly changed.' }
    Write-Host 'PASS: standalone batch first launch and fingerprint pinning'
} finally {
    $env:LOCALAPPDATA = $oldLocalAppData
    Remove-Item -LiteralPath $testRoot -Recurse -Force
}
