@echo off
setlocal EnableExtensions DisableDelayedExpansion
if not "%~1"=="" exit /b 64
set "PANDA_LAUNCHER=%~f0"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -Command "$ErrorActionPreference='Stop'; $p=[regex]::Split([IO.File]::ReadAllText($env:PANDA_LAUNCHER),'(?m)^# PANDA_POWERSHELL\r?$'); if($p.Count -ne 2){exit 1}; & ([scriptblock]::Create($p[1]))"
set "RC=%ERRORLEVEL%"
echo.
pause
exit /b %RC%

# PANDA_POWERSHELL
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2

function Get-GitHubJson($Path) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-RestMethod -Uri ("https://api.github.com/repos/Raidis6023/zakup-automation" + $Path) -Headers @{ Accept = 'application/vnd.github+json'; 'X-GitHub-Api-Version' = '2022-11-28' } -UserAgent 'PandaDeploy' -TimeoutSec 20 -MaximumRedirection 0
}

function Get-MainSha {
    $sha = [string](Get-GitHubJson '/commits/main').sha
    if ($sha -cnotmatch '^[0-9a-f]{40}$') { throw 'Invalid main SHA.' }
    $sha
}

function Assert-Workflow($Sha, $Workflow, $RequiredJobs) {
    $result = Get-GitHubJson ("/actions/workflows/$Workflow/runs?branch=main&event=push&head_sha=$Sha&per_page=1")
    $runs = @($result.workflow_runs)
    if ($runs.Count -ne 1) { throw "No push CI run for $Workflow and $Sha." }
    $run = $runs[0]
    if ($run.head_sha -cne $Sha -or $run.head_branch -cne 'main' -or
        $run.event -cne 'push' -or $run.head_repository.full_name -ine 'Raidis6023/zakup-automation' -or
        $run.status -cne 'completed' -or $run.conclusion -cne 'success' -or
        [string]$run.id -notmatch '^[1-9][0-9]*$' -or [string]$run.run_attempt -notmatch '^[1-9][0-9]*$') {
        throw "CI not successful or mismatched: $Workflow. Try again after CI finishes."
    }
    $jobs = Get-GitHubJson ("/actions/runs/$($run.id)/attempts/$($run.run_attempt)/jobs?per_page=100")
    $all = @($jobs.jobs)
    if ($jobs.total_count -ne $all.Count) { throw 'Incomplete CI job listing.' }
    foreach ($name in $RequiredJobs) {
        $matches = @($all | Where-Object { $_.name -ceq $name })
        if ($matches.Count -ne 1 -or $matches[0].status -cne 'completed' -or $matches[0].conclusion -cne 'success') {
            throw "Required CI job did not succeed: $name."
        }
        Write-Host "PASS: $name"
    }
}

function Get-CheckedRelease {
    $sha = Get-MainSha
    Write-Host "Checking main: $sha"
    Assert-Workflow $sha 'panda-deployment.yml' @('docker-release', 'windows-launcher')
    Assert-Workflow $sha 'main-typecheck.yml' @('typecheck')
    if ((Get-MainSha) -cne $sha) { throw 'Main moved during CI checks. Run again after CI finishes.' }
    $sha
}

function Show-Enrollment($PublicKey) {
    $public = (Get-Content -LiteralPath $PublicKey -Raw).Trim()
    if ($public -notmatch '^ssh-ed25519 [A-Za-z0-9+/=]+(?: [^\r\n]+)?$') { throw 'Invalid public key file.' }
    Write-Host ''
    Write-Host 'Send this PUBLIC key line to the server administrator:'
    Write-Host ('restrict,command="/usr/bin/sudo -n /usr/local/sbin/panda-update" ' + $public)
    Write-Host 'Never send the private key. Ask the administrator for the server ED25519 SHA256 fingerprint.'
    Write-Host 'Run deploy.bat again after the administrator has added your public key.'
}

function Initialize-HostTrust($Scan, $Keygen, $KnownHosts) {
    if (Test-Path -LiteralPath $KnownHosts) {
        if (-not (Test-Path -LiteralPath $KnownHosts -PathType Leaf)) { throw 'Invalid known_hosts path.' }
        return
    }
    $expected = (Read-Host 'Enter server ED25519 SHA256 fingerprint received from administrator').Trim()
    if ($expected -cnotmatch '^SHA256:[A-Za-z0-9+/]{43}$') { throw 'Invalid fingerprint. Ask the administrator.' }
    $ErrorActionPreference = 'Continue'
    $lines = @(& $Scan -T 10 -t ed25519 mpvm.gctitan.net 2>$null)
    $scanRc = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    $keys = @($lines | Where-Object { $_ -cmatch '^mpvm\.gctitan\.net ssh-ed25519 [A-Za-z0-9+/=]+$' } | Sort-Object -Unique)
    if ($scanRc -ne 0 -or $keys.Count -ne 1) { throw 'Unable to obtain one unique ED25519 server key.' }
    $tmp = [IO.Path]::GetTempFileName()
    try {
        Set-Content -LiteralPath $tmp -Value $keys[0] -Encoding Ascii
        $fingerprint = & $Keygen -lf $tmp -E sha256
        if ($LASTEXITCODE -ne 0 -or $fingerprint -cnotmatch ('^256 ' + [regex]::Escape($expected) + ' ')) {
            throw 'Server fingerprint mismatch. Connection refused.'
        }
        Move-Item -LiteralPath $tmp -Destination $KnownHosts
        Write-Host 'PASS: server identity verified.'
    } finally {
        if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force }
    }
}

function Invoke-PandaDeployment {
    $lock = $null
    try {
        $openssh = Join-Path $env:SystemRoot 'System32\OpenSSH'
        $ssh = Join-Path $openssh 'ssh.exe'
        $keygen = Join-Path $openssh 'ssh-keygen.exe'
        $scan = Join-Path $openssh 'ssh-keyscan.exe'
        foreach ($tool in @($ssh,$keygen,$scan)) {
            if (-not (Test-Path -LiteralPath $tool -PathType Leaf)) {
                throw 'Windows OpenSSH Client is required. Ask IT to enable it in Optional Features.'
            }
        }
        $dir = Join-Path $env:LOCALAPPDATA 'PandaDeploy'
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
        $lock = [IO.File]::Open((Join-Path $dir 'launcher.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
        $key = Join-Path $dir 'id_ed25519'
        $pub = $key + '.pub'
        $known = Join-Path $dir 'known_hosts'
        $config = Join-Path $dir 'ssh_config'
        if (-not (Test-Path -LiteralPath $key) -and -not (Test-Path -LiteralPath $pub)) {
            # Dedicated passwordless key for unattended one-click use; authorize only the fixed wrapper.
            $process = Start-Process -FilePath $keygen -ArgumentList ('-q -t ed25519 -N "" -C panda-deploy -f "' + $key + '"') -NoNewWindow -Wait -PassThru
            if ($process.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $key -PathType Leaf) -or -not (Test-Path -LiteralPath $pub -PathType Leaf)) {
                throw 'SSH key creation failed. Ask the administrator; do not overwrite existing keys.'
            }
            Show-Enrollment $pub
            return 10
        }
        if (-not (Test-Path -LiteralPath $key -PathType Leaf) -or -not (Test-Path -LiteralPath $pub -PathType Leaf)) {
            throw 'Incomplete SSH key pair. Ask the administrator; do not overwrite existing keys.'
        }

        Initialize-HostTrust $scan $keygen $known
        # Dedicated config avoids modifying or depending on the user's global SSH configuration.
        $keyPath = $key.Replace('\','/')
        $hostsPath = $known.Replace('\','/')
        $configLines = @(
            'Host panda-deploy'
            '    HostName mpvm.gctitan.net'
            '    User deployer'
            ('    IdentityFile "' + $keyPath + '"')
            ('    UserKnownHostsFile "' + $hostsPath + '"')
            '    GlobalKnownHostsFile none'
            '    HostKeyAlgorithms ssh-ed25519'
            '    StrictHostKeyChecking yes'
            '    UpdateHostKeys no'
            '    BatchMode yes'
            '    IdentitiesOnly yes'
            '    IdentityAgent none'
            '    PreferredAuthentications publickey'
            '    PasswordAuthentication no'
            '    KbdInteractiveAuthentication no'
            '    ClearAllForwardings yes'
            '    ConnectTimeout 10'
            '    ServerAliveInterval 15'
            '    ServerAliveCountMax 2'
        )
        [IO.File]::WriteAllLines($config,[string[]]$configLines,[Text.UTF8Encoding]::new($false))
        $sshArgs = @('-F', $config, '-T', 'panda-deploy', 'sudo -n /usr/local/sbin/panda-update')
        Write-Host 'Checking access (invalid SHA, no deployment)...'
        $ErrorActionPreference = 'Continue'
        $probe = @('invalid' | & $ssh @sshArgs 2>&1)
        $probeRc = $LASTEXITCODE
        $ErrorActionPreference = 'Stop'
        if ($probeRc -ne 1 -or -not (@($probe | ForEach-Object { $_.ToString().Trim() }) -ccontains 'ERROR: Invalid expected release SHA')) {
            $probe | ForEach-Object { Write-Host $_ }
            Show-Enrollment $pub
            return 11
        }

        $sha = Get-CheckedRelease
        Write-Host "Deploying CI-checked release: $sha"
        $ErrorActionPreference = 'Continue'
        $sha | & $ssh @sshArgs | Out-Host
        $rc = $LASTEXITCODE
        $ErrorActionPreference = 'Stop'
        if ($rc -eq 0) { Write-Host 'SUCCESS: server reported a successful deployment.' }
        elseif ($rc -eq 2) { Write-Host 'WARNING: server returned 2. Read output; operator review required. Do not retry blindly.' }
        else { Write-Host "ERROR: server returned $rc. The checkout may have advanced. Do not retry blindly; contact administrator." }
        return $rc
    } catch {
        Write-Host ("ERROR: " + $_.Exception.Message)
        Write-Host 'Deployment not started or result uncertain. If SSH deployment began, contact administrator before retrying.'
        return 1
    } finally {
        if ($null -ne $lock) { $lock.Dispose() }
    }
}

exit (Invoke-PandaDeployment)
