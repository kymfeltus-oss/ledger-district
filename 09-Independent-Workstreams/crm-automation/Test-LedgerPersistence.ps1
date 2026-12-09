param(
    [Parameter(Mandatory)][ValidateSet('BeforeSignOut', 'AfterSignIn', 'BeforeRestart', 'AfterRestart')][string]$Stage,
    [Parameter(Mandatory)][string]$Data
)

$ErrorActionPreference = 'Stop'
$state = Join-Path $Data 'automation'
$python = Join-Path $Data 'pg-venv\Scripts\python.exe'
function Read-Evidence([string]$Path) {
    Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json
}

$local = & $python -E -s -B (Join-Path $PSScriptRoot 'verify_local.py') --data $Data
if ($LASTEXITCODE -ne 0) { throw 'Local acceptance could not be verified' }
$receipt = $local | ConvertFrom-Json
$worker = Read-Evidence (Join-Path $state 'worker\health.json')
$presenter = Read-Evidence (Join-Path $state 'presenter\health.json')
$boot = (Get-CimInstance -ClassName Win32_OperatingSystem).LastBootUpTime.ToUniversalTime()
$proof = @{
    stage = $Stage; collected_utc = [DateTime]::UtcNow.ToString('o'); windows_boot_utc = $boot.ToString('o')
    worker_pid = $worker.pid; worker_session_id = $worker.session_id; worker_started_utc = $worker.started_utc
    presenter_pid = $presenter.pid; presenter_session_id = $presenter.session_id; presenter_started_utc = $presenter.started_utc
    last_successful_hosted_connection = $worker.last_successful_hosted_connection
    last_successful_crm_sync = $worker.last_successful_crm_synchronization
    receipt_id = $receipt.receipt_id; matching_lead_count = $receipt.matching_lead_count; crm_audit_count = $receipt.crm_audit_count
    crm_receipt_count = $receipt.crm_receipt_count; alert_record_count = $receipt.alert_record_count
    alert_reference = $receipt.alert_reference; owner_confirmed_at = $receipt.owner_confirmed_at
    presented_at = $receipt.presented_at; acknowledged_at = $receipt.acknowledged_at; sound_requested_at = $receipt.sound_requested_at
    already_imported = $worker.already_imported; new_leads = $worker.new_leads
    worker_heartbeat_fresh = ([DateTimeOffset]::UtcNow - [DateTimeOffset]$worker.last_heartbeat).TotalSeconds -le 60
    presenter_heartbeat_fresh = ([DateTimeOffset]::UtcNow - [DateTimeOffset]$presenter.last_heartbeat).TotalSeconds -le 60
}
$proof.status_healthy = $worker.running -and $worker.status -eq 'healthy' -and $worker.session_id -eq 0 -and
    $presenter.running -and $presenter.status -eq 'healthy' -and $presenter.session_id -ne 0 -and
    $proof.worker_heartbeat_fresh -and $proof.presenter_heartbeat_fresh
$proof.acceptance_records_intact = $receipt.crm_receipt_count -eq 1 -and $receipt.alert_record_count -eq 1 -and
    $receipt.matching_lead_count -eq 1 -and $receipt.crm_audit_count -eq 1 -and
    $receipt.correct_lead_association -and $receipt.acknowledgment_recorded -and $worker.already_imported -ge 1 -and $worker.new_leads -eq 0
$proof.verified = $proof.status_healthy -and $proof.acceptance_records_intact

if ($Stage -in @('AfterSignIn', 'AfterRestart')) {
    $previous = if ($Stage -eq 'AfterSignIn') { 'BeforeSignOut' } else { 'BeforeRestart' }
    $prior = Read-Evidence (Join-Path $state "persistence-$previous.json")
    $proof.confirmation_and_ack_unchanged = $prior.owner_confirmed_at -eq $proof.owner_confirmed_at -and
        $prior.acknowledged_at -eq $proof.acknowledged_at
    $proof.identity_unchanged = $prior.receipt_id -eq $proof.receipt_id -and $prior.alert_reference -eq $proof.alert_reference
    $proof.presentation_not_repeated = $prior.presented_at -eq $proof.presented_at -and $prior.sound_requested_at -eq $proof.sound_requested_at
    $proof.polling_advanced = [DateTimeOffset]$proof.last_successful_crm_sync -gt [DateTimeOffset]$prior.last_successful_crm_sync -and
        [DateTimeOffset]$proof.last_successful_hosted_connection -gt [DateTimeOffset]$prior.last_successful_hosted_connection
    $proof.presenter_restarted = [DateTimeOffset]$proof.presenter_started_utc -gt [DateTimeOffset]$prior.presenter_started_utc
    if ($Stage -eq 'AfterSignIn') {
        $proof.sign_out_and_sign_in_verified = $proof.windows_boot_utc -eq $prior.windows_boot_utc -and
            $proof.worker_started_utc -eq $prior.worker_started_utc -and $proof.worker_pid -eq $prior.worker_pid -and
            $proof.presenter_restarted -and $proof.presenter_session_id -ne $prior.presenter_session_id
        $proof.verified = $proof.verified -and $proof.sign_out_and_sign_in_verified
    } else {
        $proof.startup_after_reboot_verified = [DateTimeOffset]$proof.windows_boot_utc -gt [DateTimeOffset]$prior.windows_boot_utc -and
            [DateTimeOffset]$proof.worker_started_utc -ge [DateTimeOffset]$proof.windows_boot_utc -and
            [DateTimeOffset]$proof.worker_started_utc -gt [DateTimeOffset]$prior.worker_started_utc -and
            $proof.presenter_restarted
        $proof.verified = $proof.verified -and $proof.startup_after_reboot_verified
    }
    $proof.verified = $proof.verified -and $proof.confirmation_and_ack_unchanged -and $proof.identity_unchanged -and
        $proof.presentation_not_repeated -and $proof.polling_advanced
}
$report = $proof | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $state "persistence-$Stage.json"), $report)
Write-Output $report
if (!$proof.verified) { exit 1 }
