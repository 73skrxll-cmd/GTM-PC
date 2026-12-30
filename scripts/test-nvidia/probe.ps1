# Linux x64. Run with pwsh -NoProfile -File scripts/test-nvidia/probe.ps1.
# Compile the production C# bridge with only its Windows library loader replaced.
$ErrorActionPreference = 'Stop'
if (!$IsLinux) { throw 'This simulated DRS test requires Linux.' }
$temp = [IO.Directory]::CreateTempSubdirectory('gtm-nvidia-')
try {
    $lib = Join-Path $temp.FullName 'fake.so'
    & cc -std=c11 -O2 -Wall -Werror -fPIC -shared -o $lib (Join-Path $PSScriptRoot 'fake.c')
    if ($LASTEXITCODE) { throw 'Could not compile DRS fixture' }
    $literal = '@"' + $lib.Replace('"', '""') + '"'
    $source = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '../../electron/nvidia-native.cs'))
    if (!$source.Contains('"kernel32.dll"')) { throw 'Windows library loader not found' }
    $source = $source.Replace('"kernel32.dll"', $literal) + @"

public static class DrsTest {
    [DllImport($literal)] public static extern void Setup(string scenario, int version);
    [DllImport($literal)] public static extern void Vary(string change);
    [DllImport($literal)] public static extern int Verified(int saves, int mutations);
    [DllImport($literal)] public static extern int Restored();
}
"@
    Add-Type -TypeDefinition $source -CompilerOptions '/langversion:5'
    if (![GtmNvidia]::LayoutValid()) { throw 'Unexpected DRS layout' }
    [DrsTest]::Setup('missing', 4)
    # Force loading the library for both classes before unlinking it on Linux.
    $null = [GtmNvidia]::Execute('inspect', '/test.exe', '', $false, '')
} finally {
    $temp.Delete($true)
}

function Test-Step($mode, $state, $saves, $mutations, $scope = '', $reason = '') {
    $result = [GtmNvidia]::Execute($mode, $game, $name, $case -eq 'missing', $scope)
    if (![DrsTest]::Verified($saves, $mutations) -or $result.State -ne $state -or
        ($reason -and $result.Reason -ne $reason)) {
        throw "DRS V$version $case $mode expected $state $reason, got $($result | ConvertTo-Json -Compress)"
    }
    return $result
}

$games = @{
    cs2  = @('/игра/bin/cs2.exe', 'Counter-strike 2', 'csgos2.exe')
    pubg = @('/игра/TslGame/Binaries/Win64/TslGame.exe', 'PUBG', 'TslGame_BE.exe')
    dota = @('/игра/game/bin/win64/dota2.exe', 'Dota 2', 'dota2launcher.exe')
}
$fortnite = @('/игра/FortniteGame/Binaries/Win64/FortniteClient-Win64-Shipping.exe', 'Fortnite', 'fortnitelauncher.exe')
foreach ($key in 'fortnite', 'win10', 'paged', 'legacyEnum', 'stalled') { $games[$key] = $fortnite }
$blocked = @{
    ambiguous = 'ambiguous'
    global = 'global'
    base = 'global'
    special = 'special'
    path = 'path'
    incomplete = 'incomplete'
    blank = 'incomplete'
    notExe = 'incomplete'
    wild = 'incomplete'
    duplicate = 'incomplete'
    stalled = 'incomplete'
    overrun = 'incomplete'
    large = 'large'
    manual = ''
    globalMax = 'alreadyMax'
}
foreach ($version in 4, 3) {
    $case = 'missing'
    $game = $games.cs2[0]
    $name = 'GTM PC 782c7336-c567-4447-8fa4-b8184b2068b5'
    [DrsTest]::Setup($case, $version)
    $null = Test-Step inspect missing 0 0
    $null = Test-Step apply max 1 3
    $null = Test-Step inspect max 1 3
    $null = Test-Step restore missing 2 4
    if (![DrsTest]::Restored()) { throw 'Orphan profile after restore' }

    foreach ($case in 'single', 'cs2', 'pubg', 'dota', 'preset', 'fortnite', 'win10', 'paged', 'legacyEnum', 'oneAtATime', 'transient') {
        [DrsTest]::Setup($case, $version)
        $fixture = if ($games.ContainsKey($case)) { $games[$case] } else { $games.cs2 }
        $game, $name, $other = $fixture
        $before = Test-Step inspect available 0 0
        $scope = $before.Scope
        if (!$scope -or $before.Name -ne $name -or
            $before.Applications -notcontains [IO.Path]::GetFileName($game)) {
            throw "$case failed to identify the selected game"
        }
        if ($case -ne 'single') {
            if ($case -eq 'win10' -and $before.Applications[1] -ne 'FortniteClient-Win64-Shipping_EAC') { throw 'Lost alias' }
            $expected = if ($case -eq 'win10') { 8 } elseif ($name -eq 'Fortnite') { 7 } else { 2 }
            if ($before.Applications.Count -ne $expected -or $before.Applications -notcontains $other) {
                throw "$case missing shared EXE"
            }
            $null = Test-Step apply error 0 0
            foreach ($change in 'replaced', 'launcher') {
                [DrsTest]::Vary($change)
                $null = Test-Step apply error 0 0 $scope
            }
            [DrsTest]::Vary('reordered')
        }
        $null = Test-Step apply max 1 1 $scope
        $stored = Test-Step inspect max 1 1
        if ($stored.Scope -cne $scope) { throw "$case changed scope after apply" }
        if ($case -ne 'single') {
            [DrsTest]::Vary('replaced')
            $null = Test-Step restore changed 1 1 $scope
            [DrsTest]::Vary('incomplete')
            $null = Test-Step restore error 1 1 $scope
            [DrsTest]::Vary('')
        }
        $null = Test-Step restore available 2 2 $scope
        if (![DrsTest]::Restored()) { throw "$case lost existing settings" }
        Write-Host "DRS V$version applied and restored $case"
    }

    if ($version -eq 4) { $blocked.command = 'special' } else { $blocked.Remove('command') }
    foreach ($case in $blocked.Keys) {
        $game, $name, $other = if ($games.ContainsKey($case)) { $games[$case] } else { $games.cs2 }
        [DrsTest]::Setup($case, $version)
        $state = if ($case -in 'manual','globalMax') { 'external' } else { 'conflict' }
        $result = Test-Step inspect $state 0 0 '' $blocked[$case]
        if ($case -eq 'incomplete' -and ($result.Code -ne -7 -or $result.Expected -ne 2 -or $result.Received -ne 1)) {
            throw 'Missing NVAPI status or progress'
        }
        if ($case -eq 'stalled' -and ($result.Issue -ne 'count' -or $result.Received -ne 2 -or $result.Expected -ne 7)) {
            throw 'Incorrect partial page diagnostic'
        }
        $null = Test-Step apply error 0 0 $result.Scope
    }
    Write-Host "DRS V$version passed new profile and $($blocked.Count) protected cases"
}
