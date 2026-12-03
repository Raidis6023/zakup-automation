@echo off
setlocal EnableExtensions DisableDelayedExpansion

set "REPO=Raidis6023/zakup-automation"
set "BRANCH=main"
if not defined PANDA_SSH_TARGET set "PANDA_SSH_TARGET=deployer@mpvm.gctitan.net"
if not "%PANDA_SSH_TARGET:~0,9%"=="deployer@" goto invalid_ssh_target

set "TMP_BASE=%TEMP%\panda-deploy-%RANDOM%-%RANDOM%"
set "PR_REQUIRED_FILE=%TMP_BASE%-pr-required.txt"
set "ADMIN_ENFORCED_FILE=%TMP_BASE%-admin-enforced.txt"
set "STRICT_FILE=%TMP_BASE%-strict.txt"
set "FORCE_PUSH_FILE=%TMP_BASE%-force-push.txt"
set "DELETION_FILE=%TMP_BASE%-deletions.txt"
set "CHECKS_FILE=%TMP_BASE%-checks.txt"
set "SHA_FILE=%TMP_BASE%-sha.txt"
set "VERIFY_SHA_FILE=%TMP_BASE%-verify-sha.txt"
set "RUN_FIELD_FILE=%TMP_BASE%-run.txt"
set "EXIT_CODE=1"

if not "%~1"=="" goto invalid_arguments
if not defined TEMP goto missing_temp
if not defined PANDA_SSH_TARGET goto missing_ssh_target
if "%PANDA_SSH_TARGET:~0,1%"=="-" goto invalid_ssh_target
if not "%PANDA_SSH_TARGET: =%"=="%PANDA_SSH_TARGET%" goto invalid_ssh_target

where gh >nul 2>&1
if errorlevel 1 goto missing_gh
where ssh >nul 2>&1
if errorlevel 1 goto missing_ssh

gh auth status >nul 2>&1
if errorlevel 1 goto github_auth_failed

echo.
echo === Checking GitHub branch protection ===
gh api "repos/%REPO%/branches/%BRANCH%/protection" --jq ".required_pull_request_reviews != null" > "%PR_REQUIRED_FILE%" 2>nul
if errorlevel 1 goto branch_protection_unavailable
set "PR_REQUIRED="
set /p PR_REQUIRED=<"%PR_REQUIRED_FILE%"
if /i not "%PR_REQUIRED%"=="true" goto branch_protection_missing

gh api "repos/%REPO%/branches/%BRANCH%/protection" --jq ".enforce_admins.enabled" > "%ADMIN_ENFORCED_FILE%" 2>nul
if errorlevel 1 goto branch_protection_unavailable
set "ADMIN_ENFORCED="
set /p ADMIN_ENFORCED=<"%ADMIN_ENFORCED_FILE%"
if /i not "%ADMIN_ENFORCED%"=="true" goto admins_not_enforced

gh api "repos/%REPO%/branches/%BRANCH%/protection/required_status_checks" --jq ".strict" > "%STRICT_FILE%" 2>nul
if errorlevel 1 goto required_checks_missing
set "STRICT="
set /p STRICT=<"%STRICT_FILE%"
if /i not "%STRICT%"=="true" goto checks_not_strict

gh api "repos/%REPO%/branches/%BRANCH%/protection" --jq ".allow_force_pushes.enabled" > "%FORCE_PUSH_FILE%" 2>nul
if errorlevel 1 goto branch_protection_unavailable
set "FORCE_PUSH_ALLOWED="
set /p FORCE_PUSH_ALLOWED=<"%FORCE_PUSH_FILE%"
if /i not "%FORCE_PUSH_ALLOWED%"=="false" goto force_pushes_allowed

gh api "repos/%REPO%/branches/%BRANCH%/protection" --jq ".allow_deletions.enabled" > "%DELETION_FILE%" 2>nul
if errorlevel 1 goto branch_protection_unavailable
set "DELETION_ALLOWED="
set /p DELETION_ALLOWED=<"%DELETION_FILE%"
if /i not "%DELETION_ALLOWED%"=="false" goto deletions_allowed

gh api "repos/%REPO%/branches/%BRANCH%/protection/required_status_checks" --jq ".checks[]? | select(.app_id == 15368) | .context" > "%CHECKS_FILE%" 2>nul
if errorlevel 1 goto required_checks_missing
findstr /x /c:"docker-release" "%CHECKS_FILE%" >nul
if errorlevel 1 goto required_checks_missing
findstr /x /c:"typecheck" "%CHECKS_FILE%" >nul
if errorlevel 1 goto required_checks_missing
findstr /x /c:"windows-launcher" "%CHECKS_FILE%" >nul
if errorlevel 1 goto required_checks_missing

echo Branch protection: PR required, administrators included, strict checks enforced, force-push and deletion disabled.

echo.
echo === Reading latest main commit ===
gh api "repos/%REPO%/commits/%BRANCH%" --jq ".sha" > "%SHA_FILE%" 2>nul
if errorlevel 1 goto github_api_failed
set "TARGET_SHA="
set /p TARGET_SHA=<"%SHA_FILE%"
if not defined TARGET_SHA goto github_api_failed
if "%TARGET_SHA:~39,1%"=="" goto invalid_sha
if not "%TARGET_SHA:~40,1%"=="" goto invalid_sha
echo Target SHA: %TARGET_SHA%

echo.
echo === Checking CI for this exact commit ===
call :get_run_field "panda-deployment.yml" "headSha"
if errorlevel 1 goto docker_ci_missing
set "DOCKER_SHA=%RUN_VALUE%"
call :get_run_field "panda-deployment.yml" "status"
if errorlevel 1 goto docker_ci_missing
set "DOCKER_STATUS=%RUN_VALUE%"
call :get_run_field "panda-deployment.yml" "conclusion"
if errorlevel 1 goto docker_ci_missing
set "DOCKER_CONCLUSION=%RUN_VALUE%"

if not "%DOCKER_SHA%"=="%TARGET_SHA%" goto docker_ci_failed
if /i not "%DOCKER_STATUS%"=="completed" goto docker_ci_failed
if /i not "%DOCKER_CONCLUSION%"=="success" goto docker_ci_failed

call :get_run_field "main-typecheck.yml" "headSha"
if errorlevel 1 goto typecheck_ci_missing
set "TYPECHECK_SHA=%RUN_VALUE%"
call :get_run_field "main-typecheck.yml" "status"
if errorlevel 1 goto typecheck_ci_missing
set "TYPECHECK_STATUS=%RUN_VALUE%"
call :get_run_field "main-typecheck.yml" "conclusion"
if errorlevel 1 goto typecheck_ci_missing
set "TYPECHECK_CONCLUSION=%RUN_VALUE%"

if not "%TYPECHECK_SHA%"=="%TARGET_SHA%" goto typecheck_ci_failed
if /i not "%TYPECHECK_STATUS%"=="completed" goto typecheck_ci_failed
if /i not "%TYPECHECK_CONCLUSION%"=="success" goto typecheck_ci_failed

echo Docker CI: success
echo TypeScript CI: success

echo.
echo === Rechecking main before SSH ===
gh api "repos/%REPO%/commits/%BRANCH%" --jq ".sha" > "%VERIFY_SHA_FILE%" 2>nul
if errorlevel 1 goto github_api_failed
set "VERIFY_SHA="
set /p VERIFY_SHA=<"%VERIFY_SHA_FILE%"
if not "%VERIFY_SHA%"=="%TARGET_SHA%" goto main_moved

echo.
echo === Starting restricted server update ===
echo SSH target: %PANDA_SSH_TARGET%
echo The server wrapper fetches main and performs its own guarded update.
echo.
ssh -T -o BatchMode=yes -o PreferredAuthentications=publickey -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o StrictHostKeyChecking=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=2 "%PANDA_SSH_TARGET%" "sudo -n /usr/local/sbin/panda-update"
set "DEPLOY_RC=%ERRORLEVEL%"

if "%DEPLOY_RC%"=="0" goto deployment_success
if "%DEPLOY_RC%"=="2" goto scheduler_review

echo.
echo ERROR: server update returned exit code %DEPLOY_RC%.
echo The checkout may already have advanced before a later deployment step failed.
echo Do not retry blindly. Verify checkout SHA, both container SHAs, logs and scheduler state first.
set "EXIT_CODE=%DEPLOY_RC%"
goto finish

:deployment_success
echo.
echo SUCCESS: server wrapper reported a successful update and HTTPS check.
set "EXIT_CODE=0"
goto finish

:scheduler_review
echo.
echo WARNING: server returned exit code 2.
echo This normally means the Scheduler queue is blocked after the HTTPS smoke check.
echo Read the server output above and confirm the Scheduler-review message.
echo This is an operator-review state, not a reason to retry deployment.
set "EXIT_CODE=2"
goto finish

:invalid_arguments
echo ERROR: deploy.bat does not accept arguments.
set "EXIT_CODE=64"
goto finish

:missing_temp
echo ERROR: TEMP is not defined.
set "EXIT_CODE=10"
goto finish

:missing_ssh_target
echo ERROR: PANDA_SSH_TARGET is empty.
set "EXIT_CODE=10"
goto finish

:invalid_ssh_target
echo ERROR: PANDA_SSH_TARGET must be deployer@host or deployer@SSH-alias without spaces or options.
set "EXIT_CODE=10"
goto finish

:missing_gh
echo ERROR: GitHub CLI (gh) is not installed or not available in PATH.
set "EXIT_CODE=10"
goto finish

:missing_ssh
echo ERROR: OpenSSH client (ssh) is not installed or not available in PATH.
set "EXIT_CODE=10"
goto finish

:github_auth_failed
echo ERROR: GitHub CLI is not authenticated. Run gh auth login first.
set "EXIT_CODE=11"
goto finish

:branch_protection_unavailable
echo ERROR: Cannot read classic branch protection for main.
echo Check gh permissions: repository read, Actions read and Administration read.
echo The script fails closed when branch protection cannot be verified.
set "EXIT_CODE=12"
goto finish

:branch_protection_missing
echo ERROR: main must require pull requests before merging.
set "EXIT_CODE=12"
goto finish

:admins_not_enforced
echo ERROR: main branch protection must also apply to administrators.
set "EXIT_CODE=12"
goto finish

:checks_not_strict
echo ERROR: required status checks must require the branch to be up to date.
set "EXIT_CODE=12"
goto finish

:force_pushes_allowed
echo ERROR: force pushes must be disabled for main.
set "EXIT_CODE=12"
goto finish

:deletions_allowed
echo ERROR: branch deletion must be disabled for main.
set "EXIT_CODE=12"
goto finish

:required_checks_missing
echo ERROR: main must require docker-release, windows-launcher and typecheck from the GitHub Actions app (app_id 15368).
set "EXIT_CODE=12"
goto finish

:github_api_failed
echo ERROR: GitHub API request failed. Check connectivity and gh permissions.
set "EXIT_CODE=13"
goto finish

:invalid_sha
echo ERROR: GitHub returned an invalid main commit SHA.
set "EXIT_CODE=13"
goto finish

:docker_ci_missing
echo ERROR: no readable Panda deployment workflow run exists for the target main SHA.
set "EXIT_CODE=20"
goto finish

:docker_ci_failed
echo ERROR: Panda deployment CI has not completed successfully for the target main SHA.
set "EXIT_CODE=20"
goto finish

:typecheck_ci_missing
echo ERROR: no readable TypeScript workflow run exists for the target main SHA.
set "EXIT_CODE=21"
goto finish

:typecheck_ci_failed
echo ERROR: TypeScript CI has not completed successfully for the target main SHA.
set "EXIT_CODE=21"
goto finish

:main_moved
echo ERROR: main changed while CI was being checked. Run deploy.bat again after CI finishes.
set "EXIT_CODE=22"
goto finish

:finish
for %%F in ("%PR_REQUIRED_FILE%" "%ADMIN_ENFORCED_FILE%" "%STRICT_FILE%" "%FORCE_PUSH_FILE%" "%DELETION_FILE%" "%CHECKS_FILE%" "%SHA_FILE%" "%VERIFY_SHA_FILE%" "%RUN_FIELD_FILE%") do if exist "%%~F" del /q "%%~F" >nul 2>&1
endlocal & exit /b %EXIT_CODE%

:get_run_field
set "RUN_VALUE="
gh run list --repo "%REPO%" --branch "%BRANCH%" --event push --commit "%TARGET_SHA%" --workflow "%~1" --limit 1 --json "%~2" --jq ".[0].%~2" > "%RUN_FIELD_FILE%" 2>nul
if errorlevel 1 exit /b 1
set /p RUN_VALUE=<"%RUN_FIELD_FILE%"
if not defined RUN_VALUE exit /b 1
exit /b 0
