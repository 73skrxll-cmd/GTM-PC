# Only launch copies built by this job on an empty, disposable Windows runner.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'This check requires a fresh GitHub-hosted Windows runner.'
}
function Get-GtmProcesses {
    @(Get-Process -Name 'GTM PC' -ErrorAction SilentlyContinue)
}
function Wait-GtmWindow($launcher) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    do {
        if ($launcher.HasExited) { throw "Launcher exited before showing a window (exit code $($launcher.ExitCode))." }
        foreach ($candidate in Get-GtmProcesses) {
            if ($candidate.MainWindowHandle -ne [IntPtr]::Zero -and $candidate.MainWindowTitle -like '*GTM PC*') {
                # This handle comes from Get-Process, not Start-Process. Retain
                # it before WM_CLOSE so the exit code survives a fast exit.
                $null = $candidate.Handle
                return $candidate
            }
        }
        Start-Sleep -Milliseconds 35
    } while ($clock.Elapsed.TotalSeconds -lt 55)
    throw 'No visible GTM PC main window on the disposable desktop.'
}
function Test-GtmClose([string]$Executable, [int]$DelayMs, [switch]$SecondLaunch, [switch]$ImmediateRelaunch) {
    if (@(Get-GtmProcesses).Count) { throw 'A previous GTM PC process is still alive.' }
    $launcher = Start-Process -FilePath $Executable -PassThru
    $main = Wait-GtmWindow $launcher
    if ($DelayMs) { Start-Sleep -Milliseconds $DelayMs }
    if ($SecondLaunch) {
        $other = Start-Process -FilePath $Executable -PassThru
        if (!$other.WaitForExit(45000) -or $other.ExitCode -ne 0) { throw 'A duplicate launch did not exit cleanly.' }
        $main.Refresh()
        if ($main.HasExited -or !$main.MainWindowHandle) { throw 'The original instance disappeared.' }
    }
    $null = $main.Handle
    $null = $launcher.Handle
    $watch = [Diagnostics.Stopwatch]::StartNew()
    if (!$main.CloseMainWindow()) { throw 'Windows rejected the close request.' }
    if ($ImmediateRelaunch) {
        # Model double-clicking the same EXE while the first launcher still
        # owns its extraction directory. Do not wait for cleanup before launch.
        $next = Start-Process -FilePath $Executable -PassThru
    }
    if (!$main.WaitForExit(8000)) { throw "Main process survived the close request ($DelayMs ms from first frame)." }
    if (!$launcher.WaitForExit(12000)) { throw 'The portable launcher is still locking its file.' }
    if ($ImmediateRelaunch) {
        $previousId = $main.Id
        if ($main.ExitCode -ne 0 -or $launcher.ExitCode -ne 0) { throw 'The first launch did not close normally.' }
        $launcher = $next
        $main = Wait-GtmWindow $launcher
        if ($main.Id -eq $previousId) { throw 'Windows returned the closed instance.' }
        $null = $launcher.Handle
        Write-Host 'PASS new window after reopening the portable EXE immediately after WM_CLOSE.'
        $watch.Restart()
        if (!$main.CloseMainWindow() -or !$main.WaitForExit(8000) -or !$launcher.WaitForExit(12000)) {
            throw 'The reopened application did not close normally.'
        }
    }
    while (@(Get-GtmProcesses).Count -and $watch.Elapsed.TotalSeconds -lt 15) { Start-Sleep -Milliseconds 50 }
    if (@(Get-GtmProcesses).Count) { throw 'Electron helpers survived the last window.' }
    if ($main.ExitCode -ne 0 -or $launcher.ExitCode -ne 0) { throw "Abnormal exit ($($main.ExitCode), $($launcher.ExitCode))." }
    Write-Host "PASS $(Split-Path -Leaf $Executable): WM_CLOSE after $DelayMs ms, duplicate=$($SecondLaunch.IsPresent), closed in $($watch.ElapsedMilliseconds) ms, zero remaining GTM PC processes."
}

$unpacked = (Resolve-Path 'release/win-unpacked/GTM PC.exe').Path
$portable = @(Get-ChildItem 'release/GTM-PC-Portable-*-x64.exe')
if ($portable.Count -ne 1) { throw 'Expected exactly one portable build.' }
$testDir = New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP ("GtmExit-" + [guid]::NewGuid().ToString('N')))
$first = Join-Path $testDir.FullName 'GTM portable.exe'
$second = Join-Path $testDir.FullName 'GTM PC.exe'
Copy-Item -LiteralPath $portable[0].FullName -Destination $first
Test-GtmClose $first 0
Move-Item -LiteralPath $first -Destination $second
Test-GtmClose $second 150
Move-Item -LiteralPath $second -Destination $first
Test-GtmClose $unpacked 0
Test-GtmClose $unpacked 4600
Test-GtmClose $first 0 -SecondLaunch
Move-Item -LiteralPath $first -Destination $second
Test-GtmClose $second 0 -ImmediateRelaunch
Move-Item -LiteralPath $second -Destination $first
Write-Host 'PASS immediate close, repeated launch, delayed FPS startup and portable file moves.'

# Use two byte-identical copies of the just-built portable. Exercise only this
# job's own files on the disposable runner, with the real outer NSIS launcher.
$updateDir = Join-Path $testDir.FullName '.gtm-update-abc123'
$null = New-Item -ItemType Directory -Path $updateDir
Copy-Item -LiteralPath $first -Destination (Join-Path $updateDir 'new.exe')
$launcher = Start-Process -FilePath $first -PassThru
$main = Wait-GtmWindow $launcher
$env:GTM_UPDATE_EXE = $first
$env:GTM_UPDATE_HASH = (Get-FileHash -LiteralPath $first).Hash.ToLowerInvariant()
$env:GTM_UPDATE_DIR = $updateDir
$env:GTM_UPDATE_PARENT = [string]$launcher.Id
$env:GTM_UPDATE_PID = [string]$main.Id
$env:GTM_UPDATE_VERSION = (Get-Content 'package.json' -Raw | ConvertFrom-Json).version
$env:GTM_UPDATE_TOKEN = [guid]::NewGuid().ToString()
$worker = Get-Content 'electron/replace-portable.ps1' -Raw
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($worker))
$argList = @('-NoProfile','-NonInteractive','-WindowStyle','Hidden','-EncodedCommand',$encoded)
$workerOut = Join-Path $testDir.FullName 'ready.log'
$workerErr = Join-Path $testDir.FullName 'worker.log'
$helper = Start-Process -FilePath 'powershell.exe' -ArgumentList $argList -PassThru -RedirectStandardOutput $workerOut -RedirectStandardError $workerErr
$timeout = [Diagnostics.Stopwatch]::StartNew()
while (!(Test-Path $workerOut) -or !(Select-String -Path $workerOut -Pattern 'GTM_READY' -Quiet)) {
    if ($helper.HasExited -or $timeout.Elapsed.TotalSeconds -gt 25) {
        Get-Content $workerErr
        throw 'Portable update helper did not become ready.'
    }
    Start-Sleep -Milliseconds 100
}
if (!$main.CloseMainWindow() -or !$launcher.WaitForExit(18000)) { throw 'Portable did not close for update.' }
if (!$helper.WaitForExit(100000) -or $helper.ExitCode -ne 0) {
    Get-Content $workerErr
    throw "Update helper exit code $($helper.ExitCode)."
}
if (Test-Path $updateDir) { throw 'New window did not acknowledge the update.' }
$updated = Get-GtmProcesses | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.MainWindowTitle -like '*GTM PC*' } | Select-Object -First 1
if (!$updated -or $updated.Id -eq $main.Id -or !$updated.CloseMainWindow() -or !$updated.WaitForExit(12000)) { throw 'Updated window did not start or close.' }
Write-Host 'PASS portable EXE verified, replaced in the same folder and relaunched with acknowledgement.'
