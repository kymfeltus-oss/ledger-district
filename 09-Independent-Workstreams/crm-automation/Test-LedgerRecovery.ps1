param([Parameter(Mandatory)][string]$Data)

$ErrorActionPreference = 'Stop'
$taskName = 'Ledger District CRM Worker'
$runtime = Join-Path $env:ProgramData 'LedgerDistrictAutomation\python\python.exe'
$state = Join-Path $Data 'automation'
$healthPath = Join-Path $state 'worker\health.json'
$resultPath = Join-Path $state 'recovery-test.json'
$rule = 'Ledger District CRM Acceptance ' + [guid]::NewGuid().ToString()
$results = @{ started_utc = [DateTime]::UtcNow.ToString('o'); result = 'running'; scoped_firewall_rule_name = $rule }

function Save-Evidence {
    [IO.File]::WriteAllText($resultPath, ($results | ConvertTo-Json))
}

function Read-Worker {
    try { Get-Content -LiteralPath $healthPath -Raw | ConvertFrom-Json } catch { $null }
}

function Wait-Worker([int]$Seconds, [scriptblock]$Condition) {
    $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    do {
        $current = Read-Worker
        if ($current -and (& $Condition $current)) { return $current }
        Start-Sleep -Seconds 2
    } while ([DateTime]::UtcNow -lt $deadline)
    throw 'Worker acceptance condition time limit elapsed'
}

$stage = 'baseline'
Save-Evidence
try {
    $before = Read-Worker
    if ((Get-ScheduledTask -TaskPath '\' -TaskName $taskName).State -ne 'Running' -or
        $before.status -ne 'healthy' -or $before.crm_receipt_total -ne 1) {
        throw 'Expected one committed receipt and a healthy live worker'
    }
    $results.tasks = @(foreach ($name in @($taskName, 'Ledger District Owner Presenter')) {
        $task = Get-ScheduledTask -TaskPath '\' -TaskName $name
        @{ name = $task.TaskName; principal = $task.Principal.UserId; logon_type = [string]$task.Principal.LogonType;
           trigger = $task.Triggers.CimClass.CimClassName; no_overlap = [string]$task.Settings.MultipleInstances;
           restart_count = $task.Settings.RestartCount; state = [string]$task.State }
    })
    $stage = 'isolated_connectivity_failure'
    try {
        New-NetFirewallRule -Name $rule -DisplayName $rule -Direction Outbound -Action Block -Profile Any `
            -Program $runtime -Protocol TCP -RemotePort 5432 | Out-Null
        $failed = Wait-Worker 155 { param($h)
            $h.pid -eq $before.pid -and $h.retry_count -gt $before.retry_count -and
            $h.failure_category -in @('timeout', 'hosted_connection')
        }
        $results.failure_observed = $true
        $results.failure_category = $failed.failure_category
        $results.retry_count_after_failure = $failed.retry_count
        $results.retry_delay_seconds = $failed.retry_in_seconds
        $results.failed_heartbeat = $failed.last_heartbeat
        Save-Evidence
    } finally {
        if (Get-NetFirewallRule -Name $rule -ErrorAction SilentlyContinue) { Remove-NetFirewallRule -Name $rule }
        $results.scoped_firewall_rule_removed = !(Get-NetFirewallRule -Name $rule -ErrorAction SilentlyContinue)
        Save-Evidence
    }
    $stage = 'live_recovery'
    $recovered = Wait-Worker 95 { param($h)
        $h.pid -eq $before.pid -and $h.status -eq 'healthy' -and $h.consecutive_failures -eq 0 -and
        $h.last_successful_crm_synchronization -gt $before.last_successful_crm_synchronization -and
        $h.crm_receipt_total -eq 1 -and $h.already_imported -ge 1
    }
    $results.connection_recovered = $true
    $results.recovered_utc = $recovered.last_successful_crm_synchronization
    $results.replay_after_recovery_verified = $true
    Save-Evidence

    $stage = 'worker_restart'
    Stop-ScheduledTask -TaskPath '\' -TaskName $taskName
    $stopDeadline = [DateTime]::UtcNow.AddSeconds(20)
    while ((Get-ScheduledTask -TaskPath '\' -TaskName $taskName).State -eq 'Running') {
        if ([DateTime]::UtcNow -gt $stopDeadline) { throw 'Worker did not stop' }
        Start-Sleep -Seconds 1
    }
    Start-ScheduledTask -TaskPath '\' -TaskName $taskName
    $restarted = Wait-Worker 45 { param($h)
        $h.pid -ne $recovered.pid -and $h.status -eq 'healthy' -and
        $h.crm_receipt_total -eq 1 -and $h.already_imported -ge 1
    }
    $results.worker_restart_verified = $true
    $results.new_worker_started_utc = $restarted.started_utc
    $results.result = 'verified'
} catch {
    $results.result = 'failed'
    $results.stage = $stage
    $results.error_type = $_.Exception.GetType().Name
    if ($stage -eq 'worker_restart' -and (Get-ScheduledTask -TaskPath '\' -TaskName $taskName).State -eq 'Ready') {
        Start-ScheduledTask -TaskPath '\' -TaskName $taskName -ErrorAction SilentlyContinue
    }
} finally {
    if (Get-NetFirewallRule -Name $rule -ErrorAction SilentlyContinue) {
        Remove-NetFirewallRule -Name $rule -ErrorAction SilentlyContinue
    }
    $results.scoped_firewall_rule_removed = !(Get-NetFirewallRule -Name $rule -ErrorAction SilentlyContinue)
    $results.finished_utc = [DateTime]::UtcNow.ToString('o')
    Save-Evidence
}
