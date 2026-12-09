param(
    [Parameter(Mandatory)][ValidateSet('Prepare', 'ValidateCredential', 'Activate')][string]$Mode,
    [Parameter(Mandatory)][string]$Data,
    [Parameter(Mandatory)][string]$Checkpoint,
    [Parameter(Mandatory)][string]$OwnerSid,
    [ValidateRange(15, 3600)][int]$PollSeconds = 60
)

$ErrorActionPreference = 'Stop'
$taskPath = '\'
$workerTask = 'Ledger District CRM Worker'
$presenterTask = 'Ledger District Owner Presenter'
$preflightTask = 'Ledger District Reader Preflight'
$serviceSid = 'S-1-5-19'
$state = Join-Path $Data 'automation'
$runtime = Join-Path $env:ProgramData 'LedgerDistrictAutomation'
$pythonRoot = Join-Path $runtime 'python'
$statusPath = Join-Path $state 'install-status.json'
$aclBaselinePath = Join-Path $Checkpoint 'installation-acl-baseline.json'
$workerState = Join-Path $state 'worker'

function Set-InstallStatus([string]$Result, [string]$Phase, [string]$ErrorType) {
    $record = @{ result = $Result; phase = $Phase; timestamp_utc = [DateTime]::UtcNow.ToString('o') }
    if ($ErrorType) { $record.error_type = $ErrorType }
    [IO.File]::WriteAllText($statusPath, ($record | ConvertTo-Json))
}

function Set-FileAcl([string]$Path, [string[]]$Operation, [string[]]$Entries) {
    & icacls.exe $Path @Operation @Entries | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'ACL configuration failed' }
}

function Get-LedgerTask([string]$Name) {
    Get-ScheduledTask -TaskPath $taskPath -TaskName $Name -ErrorAction SilentlyContinue
}

function New-WorkerAction([switch]$Preflight, [switch]$CredentialCheck) {
    $arguments = '-E -s -B "{0}" --data "{1}" --state "{2}" --runtime "{3}" --interval {4}' -f `
        (Join-Path $runtime 'worker.py'),$Data,$state,$runtime,$PollSeconds
    if ($Preflight) { $arguments += ' --preflight' }
    if ($CredentialCheck) { $arguments += ' --credential-check' }
    New-ScheduledTaskAction -Execute (Join-Path $pythonRoot 'python.exe') -Argument $arguments -WorkingDirectory $runtime
}

function Prepare-Tasks {
    $script:phase = 'baseline_verification'
    foreach ($name in @($workerTask, $presenterTask, $preflightTask)) {
        if (Get-LedgerTask $name) { throw 'A Ledger District automation task already exists' }
    }
    if (Test-Path -LiteralPath $runtime) { throw 'Existing ProgramData runtime requires inspection' }
    $manifest = Get-Content -Raw -LiteralPath (Join-Path $Checkpoint 'baseline.json') | ConvertFrom-Json
    foreach ($name in @('crm-sync/crm_sync.py', 'hosted-inbox/inbox.py')) {
        $file = Join-Path $Checkpoint $name
        if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ine $manifest.files.$name) {
            throw 'Checkpoint source hash mismatch'
        }
    }
    $aclBaseline = foreach ($path in @($Data, (Join-Path $Data 'leads.sqlite3'), $state, (Join-Path $state 'credential'))) {
        @{ path = $path; sddl = (Get-Acl -LiteralPath $path).Sddl }
    }
    if (Test-Path -LiteralPath $aclBaselinePath) { throw 'Installation ACL baseline already exists' }
    [IO.File]::WriteAllText($aclBaselinePath, ($aclBaseline | ConvertTo-Json))

    $script:phase = 'private_runtime'
    New-Item -ItemType Directory -Path $runtime | Out-Null
    Set-FileAcl $runtime -Operation @('/inheritance:r', '/grant:r') -Entries @(
        '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F',
        "*$($OwnerSid):(OI)(CI)RX", "*$($serviceSid):(OI)(CI)RX"
    )
    foreach ($name in @('reader.py', 'operations.py', 'worker.py', 'presenter.py')) {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $runtime
    }
    foreach ($name in @('crm-sync/crm_sync.py', 'hosted-inbox/inbox.py')) {
        Copy-Item -LiteralPath (Join-Path $Checkpoint $name) -Destination $runtime
    }
    $venv = Join-Path $Data 'pg-venv'
    $venvPython = Join-Path $venv 'Scripts\python.exe'
    $basePython = & $venvPython -I -B -c 'import sys; print(sys.base_prefix)'
    if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath (Join-Path $basePython 'python.exe'))) {
        throw 'Existing Python base runtime is unavailable'
    }
    New-Item -ItemType Directory -Path $pythonRoot | Out-Null
    foreach ($name in @('python.exe', 'python3.dll', 'python312.dll', 'vcruntime140.dll', 'vcruntime140_1.dll', 'LICENSE.txt')) {
        Copy-Item -LiteralPath (Join-Path $basePython $name) -Destination $pythonRoot
    }
    Copy-Item -LiteralPath (Join-Path $basePython 'DLLs') -Destination $pythonRoot -Recurse
    $library = Join-Path $pythonRoot 'Lib'
    & robocopy.exe (Join-Path $basePython 'Lib') $library /E /XD site-packages __pycache__ /XF '*.pyc' /R:1 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw 'Base Python library copy failed' }
    $packages = Join-Path $library 'site-packages'
    New-Item -ItemType Directory -Path $packages | Out-Null
    foreach ($name in @('certifi', 'psycopg', 'psycopg_binary', 'psycopg_binary.libs', 'typing_extensions.py', 'tzdata')) {
        Copy-Item -LiteralPath (Join-Path $venv "Lib\site-packages\$name") -Destination $packages -Recurse
    }
    $runtimeVersion = & (Join-Path $pythonRoot 'python.exe') -I -B -c 'import psycopg, certifi, sqlite3; print(psycopg.__version__)'
    if ($LASTEXITCODE -ne 0 -or !$runtimeVersion) { throw 'Protected Python runtime failed smoke test' }

    $script:phase = 'service_permissions'
    foreach ($name in @('worker', 'presenter')) {
        New-Item -ItemType Directory -Path (Join-Path $state $name) -ErrorAction Stop | Out-Null
    }
    # The worker can create the CRM journal beside the database and access its own journal.
    # Its rights to existing CRM content are limited to the named database file.
    Set-FileAcl $Data -Operation @('/grant:r') -Entries @("*$($serviceSid):(X,WD,RA,REA,RC,S)")
    Set-FileAcl $Data -Operation @('/grant') -Entries @('*S-1-3-0:(OI)(CI)(IO)M')
    Set-FileAcl (Join-Path $Data 'leads.sqlite3') -Operation @('/grant:r') -Entries @("*$($serviceSid):M")
    Set-FileAcl $state -Operation @('/grant:r') -Entries @("*$($serviceSid):(X,RA,REA,RC,S)")
    Set-FileAcl (Join-Path $state 'credential') -Operation @('/grant:r') -Entries @("*$($serviceSid):(OI)(CI)RX")
    Set-FileAcl $workerState -Operation @('/grant:r') -Entries @("*$($serviceSid):(OI)(CI)M")

    $script:phase = 'disabled_task_registration'
    $limitedService = New-ScheduledTaskPrincipal -UserId $serviceSid -LogonType ServiceAccount -RunLevel Limited
    $ownerAccount = ([Security.Principal.SecurityIdentifier]::new($OwnerSid)).Translate([Security.Principal.NTAccount]).Value
    $ownerPrincipal = New-ScheduledTaskPrincipal -UserId $OwnerSid -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -Disable -StartWhenAvailable -MultipleInstances IgnoreNew `
        -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartInterval (New-TimeSpan -Minutes 1) -RestartCount 3 `
        -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    $presenterArgs = '-E -s -B "{0}" --data "{1}" --state "{2}"' -f (Join-Path $runtime 'presenter.py'),$Data,$state
    $presenterAction = New-ScheduledTaskAction -Execute (Join-Path $venv 'Scripts\pythonw.exe') `
        -Argument $presenterArgs -WorkingDirectory $runtime
    Register-ScheduledTask -TaskPath $taskPath -TaskName $workerTask -Action (New-WorkerAction) `
        -Trigger (New-ScheduledTaskTrigger -AtStartup) -Settings $settings -Principal $limitedService | Out-Null
    Register-ScheduledTask -TaskPath $taskPath -TaskName $presenterTask -Action $presenterAction `
        -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $ownerAccount) -Settings $settings -Principal $ownerPrincipal | Out-Null
    foreach ($name in @($workerTask, $presenterTask)) {
        $task = Get-LedgerTask $name
        if ($task.State -ne 'Disabled' -or $task.Settings.MultipleInstances -ne 'IgnoreNew') {
            throw 'Unexpected task settings'
        }
    }
}

function Assert-TasksDisabled {
    foreach ($name in @($workerTask, $presenterTask)) {
        if ((Get-LedgerTask $name).State -ne 'Disabled') { throw 'Expected a staged, disabled task' }
    }
}

function Invoke-ReaderPreflight([switch]$CredentialCheck) {
    $script:phase = 'session_zero_reader_preflight'
    $principal = New-ScheduledTaskPrincipal -UserId $serviceSid -LogonType ServiceAccount -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 2) `
        -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    $resultName = if ($CredentialCheck) { 'credential-check.json' } else { 'preflight.json' }
    $preflightAction = if ($CredentialCheck) { New-WorkerAction -CredentialCheck } else { New-WorkerAction -Preflight }
    $preflightResult = Join-Path $workerState $resultName
    $previousWrite = if (Test-Path -LiteralPath $preflightResult) { (Get-Item -LiteralPath $preflightResult).LastWriteTimeUtc }
    Register-ScheduledTask -TaskPath $taskPath -TaskName $preflightTask -Action $preflightAction `
        -Settings $settings -Principal $principal | Out-Null
    try {
        Start-ScheduledTask -TaskPath $taskPath -TaskName $preflightTask
        $deadline = [DateTime]::UtcNow.AddSeconds(90)
        do {
            Start-Sleep -Seconds 2
            if ((Test-Path -LiteralPath $preflightResult) -and
                (!$previousWrite -or (Get-Item -LiteralPath $preflightResult).LastWriteTimeUtc -gt $previousWrite)) {
                $proof = Get-Content -Raw -LiteralPath $preflightResult | ConvertFrom-Json
                break
            }
        } while ([DateTime]::UtcNow -lt $deadline)
        if (!$proof -or $proof.result -ne 'verified' -or $proof.session_id -ne 0 -or !$proof.credential_decrypted -or
            !$proof.transaction_read_only -or !$proof.crm_file_read_write_access -or
            (!$CredentialCheck -and !$proof.acceptance_receipt_verified)) {
            throw 'Session 0 credential, hosted reader or CRM preflight did not pass'
        }
    } finally {
        if ((Get-LedgerTask $preflightTask).State -eq 'Running') {
            Stop-ScheduledTask -TaskPath $taskPath -TaskName $preflightTask
        }
        Unregister-ScheduledTask -TaskPath $taskPath -TaskName $preflightTask -Confirm:$false
    }
}

function Activate-Tasks {
    $script:phase = 'acceptance_gate'
    Assert-TasksDisabled
    $enrollment = Join-Path $state 'enrollment.json'
    $evidence = Get-Content -Raw -LiteralPath $enrollment | ConvertFrom-Json
    $parsedReceipt = [Guid]::Empty
    if ($evidence.hosted_match_count -ne 1 -or !$evidence.authenticated -or !$evidence.reader_permissions_verified -or
        !$evidence.transaction_read_only -or ![Guid]::TryParse([string]$evidence.receipt_id, [ref]$parsedReceipt)) {
        throw 'Hosted acceptance inquiry reconciliation is required'
    }
    Copy-Item -LiteralPath $enrollment -Destination $runtime -Force
    Invoke-ReaderPreflight

    $script:phase = 'activation'
    try {
        Enable-ScheduledTask -TaskPath $taskPath -TaskName $workerTask | Out-Null
        Enable-ScheduledTask -TaskPath $taskPath -TaskName $presenterTask | Out-Null
        Start-ScheduledTask -TaskPath $taskPath -TaskName $workerTask
        Start-ScheduledTask -TaskPath $taskPath -TaskName $presenterTask
    } catch {
        foreach ($name in @($workerTask, $presenterTask)) {
            Disable-ScheduledTask -TaskPath $taskPath -TaskName $name -ErrorAction SilentlyContinue | Out-Null
            Stop-ScheduledTask -TaskPath $taskPath -TaskName $name -ErrorAction SilentlyContinue
        }
        throw
    }
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'An elevated Windows token is required' }
$phase = 'starting'
try {
    Set-InstallStatus 'running' $Mode
    switch ($Mode) {
        'Prepare' { Prepare-Tasks }
        'ValidateCredential' {
            Assert-TasksDisabled
            Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'worker.py') -Destination $runtime -Force
            Invoke-ReaderPreflight -CredentialCheck
            Assert-TasksDisabled
        }
        'Activate' { Activate-Tasks }
    }
    Set-InstallStatus 'verified' $Mode
} catch {
    Set-InstallStatus 'failed' $phase $_.Exception.GetType().Name
    exit 1
}
