param([Parameter(Mandatory)][string]$Data)

$ErrorActionPreference = 'Stop'
$state = Join-Path $Data 'automation'
$runtime = Join-Path $env:ProgramData 'LedgerDistrictAutomation'
$specifications = @(
    @{ Name = 'Ledger District CRM Worker'; Trigger = 'MSFT_TaskBootTrigger'; Logon = 'ServiceAccount';
       Health = 'worker'; Program = (Join-Path $runtime 'python\python.exe'); Entry = 'worker.py' },
    @{ Name = 'Ledger District Owner Presenter'; Trigger = 'MSFT_TaskLogonTrigger'; Logon = 'Interactive';
       Health = 'presenter'; Program = (Join-Path $Data 'pg-venv\Scripts\pythonw.exe'); Entry = 'presenter.py' }
)

$tasks = foreach ($specification in $specifications) {
    $task = Get-ScheduledTask -TaskPath '\' -TaskName $specification.Name
    $info = $task | Get-ScheduledTaskInfo
    $health = Get-Content -Raw -LiteralPath (Join-Path $state "$($specification.Health)\health.json") | ConvertFrom-Json
    $process = Get-CimInstance Win32_Process -Filter "ProcessId=$($health.pid)"
    $age = ([DateTimeOffset]::UtcNow - [DateTimeOffset]$health.last_heartbeat).TotalSeconds
    $isWorker = $specification.Health -eq 'worker'
    $account = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid
    $principal = $task.Principal.UserId
    $principalSid = if ($principal -match '^S-\d-') { $principal } else {
        ([Security.Principal.NTAccount]::new($principal)).Translate([Security.Principal.SecurityIdentifier]).Value
    }
    $action = @($task.Actions)
    $trigger = @($task.Triggers)
    [ordered]@{
        name = $task.TaskName; enabled = $task.Settings.Enabled; state = [string]$task.State
        trigger = $trigger[0].CimClass.CimClassName; trigger_matches = $trigger.Count -eq 1 -and $trigger[0].CimClass.CimClassName -eq $specification.Trigger
        principal_sid = $principalSid; logon_type = [string]$task.Principal.LogonType
        identity_matches = $account.ReturnValue -eq 0 -and $account.Sid -eq $principalSid -and
            $task.Principal.LogonType -eq $specification.Logon -and (!$isWorker -or $principalSid -eq 'S-1-5-19')
        no_overlap = [string]$task.Settings.MultipleInstances; restart_count = $task.Settings.RestartCount
        restart_interval = $task.Settings.RestartInterval; execution_limit = $task.Settings.ExecutionTimeLimit
        configured_poll_interval = if ($isWorker -and $action[0].Arguments -match '--interval\s+(\d+)') { [int]$Matches[1] } else { $null }
        action_matches = $action.Count -eq 1 -and $action[0].Execute -ieq $specification.Program -and
            $action[0].Arguments -like "*$($specification.Entry)*" -and $process.CommandLine -like "*$($specification.Entry)*"
        live_process_id = $process.ProcessId; session_id = $process.SessionId; healthy = $health.status -eq 'healthy' -and $age -ge 0 -and $age -le 60
        last_run_utc = $info.LastRunTime.ToUniversalTime().ToString('o')
    }
}

$receipt = Get-Content -Raw -LiteralPath (Join-Path $state 'recovery-test.json') | ConvertFrom-Json
$private = Join-Path $state 'credential'
$allowed = @('S-1-5-18','S-1-5-19','S-1-5-32-544', $tasks[1].principal_sid)
$credentialAcl = foreach ($path in @($private, (Join-Path $private 'reader.dpapi'))) {
    $allowedSids = @((Get-Acl -LiteralPath $path).Access | Where-Object AccessControlType -eq 'Allow' | ForEach-Object {
        $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
    })
    [ordered]@{ name = (Split-Path -Leaf $path); approved_accounts_only = !@($allowedSids | Where-Object { $_ -notin $allowed }).Count;
        local_service_present = $allowedSids -contains 'S-1-5-19'; owner_present = $allowedSids -contains $tasks[1].principal_sid }
}
$rules = @(Get-NetFirewallRule -Name 'Ledger District CRM Acceptance *' -ErrorAction SilentlyContinue)
$logs = foreach ($component in @('worker', 'presenter')) {
    $path = Join-Path $state "$component\operational.log"
    $files = @(Get-ChildItem -LiteralPath (Split-Path -Parent $path) -File -Filter 'operational.log*')
    $entries = @(foreach ($file in $files) { Get-Content -LiteralPath $file.FullName })
    [ordered]@{ component = $component; nonempty = (Get-Item -LiteralPath $path).Length -gt 0;
        retry_entries = @($entries | Where-Object { $_ -match '\bWARNING retry category=' }).Count;
        recovery_entries = @($entries | Where-Object { $_ -match '\bINFO recovered previous_category=' }).Count;
        sound_requests = @($entries | Where-Object { $_ -match '\bINFO alert_sound_requested_successfully$' }).Count;
        receipt_confirmations = @($entries | Where-Object { $_ -match '\bINFO owner_confirmed_alert_receipt$' }).Count;
        acknowledgments = @($entries | Where-Object { $_ -match '\bINFO owner_acknowledged_alert$' }).Count }
}
$report = [ordered]@{
    captured_utc = [DateTimeOffset]::UtcNow.ToString('o'); tasks = @($tasks); credential_acl = @($credentialAcl);
    temporary_firewall_rule_count = $rules.Count; recovery_rule_removed = $receipt.scoped_firewall_rule_removed;
    logs = @($logs)
}
$report.verified = !@($tasks | Where-Object {
    !$_.enabled -or $_.state -ne 'Running' -or !$_.trigger_matches -or !$_.identity_matches -or !$_.healthy -or
    !$_.action_matches -or $_.no_overlap -ne 'IgnoreNew' -or $_.restart_count -ne 3 -or
    $_.restart_interval -ne 'PT1M' -or $_.execution_limit -ne 'PT0S'
}).Count -and $tasks[0].configured_poll_interval -eq 60 -and $tasks[0].session_id -eq 0 -and $tasks[1].session_id -ne 0 -and
    !@($credentialAcl | Where-Object { !$_.approved_accounts_only -or !$_.local_service_present -or !$_.owner_present }).Count -and
    $report.temporary_firewall_rule_count -eq 0 -and $report.recovery_rule_removed -and
    !@($logs | Where-Object { !$_.nonempty }).Count

$json = $report | ConvertTo-Json -Depth 6
[IO.File]::WriteAllText((Join-Path $state 'release-task-audit.json'), $json)
Write-Output $json
if (!$report.verified) { exit 1 }
