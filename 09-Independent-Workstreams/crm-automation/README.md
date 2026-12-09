# Ledger District CRM and owner alerts

The CRM worker uses the existing `crm_sync.sync` transaction and the hash-pinned, read-only hosted inbox. The desktop presenter uses the committed local receipt ledger as its notification queue. A receipt committed during sign-out is pending as soon as it is in the ledger. The presenter writes the corresponding hashed alert row at the next owner sign-in. The original scripts and SQLite database paths are reused.

## Scheduled tasks

- **Ledger District CRM Worker** starts at Windows startup as `NT AUTHORITY\LOCAL SERVICE`. The default interval is 60 seconds. Set `-PollSeconds` during preparation to configure it.
- **Ledger District Owner Presenter** starts at the owner’s interactive logon. It shows a private desktop window and requests a Windows sound for each displayed alert. The owner selects **Confirm receipt** and then **Acknowledge**.
- Both tasks use IgnoreNew, run on battery, have no execution-duration cap, and allow three Scheduler restarts at one-minute intervals following a failed process. The worker retries expected failures internally, caps retry delay at five minutes, and stops a full 100-row poll for reconciliation. Both tasks remain disabled after preparation.

## Production gate and credential

The masked enrollment dialog checks `ld_prod_reader`, its grants and transaction read-only state, and the original receipt. It accepts an exact acceptance-name match or the receipt UUID from the owner’s original website confirmation. The intake can associate multiple receipts with an existing lead, so the name visible in the inbox may belong to an earlier receipt.

The reader password is stored as a machine-scoped Windows DPAPI blob in `%LOCALAPPDATA%\LedgerDistrict\automation\credential`. Windows ACLs restrict it to the owner, Local Service, SYSTEM and administrators. Local Service can decrypt it in Session 0 without an interactive owner logon. The password is passed to the TLS-verified PostgreSQL driver in process memory. Treat the encrypted blob and the owner’s Windows account as sensitive.

The elevated installer’s `Prepare` mode stages the runtime and disabled tasks. `ValidateCredential` runs a one-time Session 0 credential and access check while both tasks remain disabled. `Activate` requires a successful acceptance-receipt reconciliation and runs a fresh no-trigger preflight as the actual worker identity. It verifies credential decryption, reader permissions and read-only transaction mode, the acceptance receipt’s visibility, and local CRM file and directory access before enabling the tasks.

## Health and notification state

`health.py --data <private LedgerDistrict path>` reports both heartbeats, pending and acknowledged counts, enrollment and preflight status, and the latest logged operating state without printing receipt IDs or customer details. Each task has a rotating `operational.log` and a `health.json` in its own subdirectory of `%LOCALAPPDATA%\LedgerDistrict\automation`. A warning is logged at 80 visible receipts. At 100, reconcile hosted history before resuming imports.

Alert records use the receipt digest as a stable identifier. A presented timestamp records a viewable window on the interactive desktop. Actual delivery requires the owner’s separate receipt confirmation. Acknowledgment keeps its own timestamp. An unacknowledged alert is restored to the same window after sign-in or restart. A durable sound claim prevents a repeat beep. If the process stops between claiming the sound and requesting it, the visual alert remains pending for the owner.

## Acceptance evidence

Original inquiry reconciliation and the authorized alternate test have separate private JSON evidence in the automation directory. `verify_local.py` compares the captured alternate UUID to the CRM ledger, lead association, audit record, and acknowledgment state. The owner personally confirms receipt and acknowledges the alert before the local check records those outcomes.

`Test-LedgerRecovery.ps1` tests a live network failure for the dedicated CRM executable, removes the scoped firewall rule, verifies replay after recovery, then restarts only the CRM task. It saves `recovery-test.json` with the rule name and removal status. If interrupted before removal, use that exact rule name to remove the temporary outbound block. `Test-LedgerPersistence.ps1` records the boot time, process start times, and the receipt and acknowledgment before and after sign-out or reboot. Run the reboot portion only after explicit owner approval.

## Rollback and recovery

1. Open elevated PowerShell. Disable and stop **Ledger District CRM Worker** and **Ledger District Owner Presenter** in Task Scheduler. If staging was interrupted, also stop and unregister **Ledger District Reader Preflight** if it exists.
2. Preserve the worker and presenter logs, present SQLite files, and enrollment evidence. Compare the `baseline.json` manifest against the checkpoint copies. The checkpoint contains integrity-checked SQLite backups and verified copies of the prior scripts and evidence.
3. If withdrawing the install, use `installation-acl-baseline.json` in the checkpoint to restore access rules on the original paths. Unregister the two tasks. Retire the protected `%ProgramData%\LedgerDistrictAutomation` runtime and the encrypted enrollment blob only once they are no longer needed. Keep the baseline and operational evidence.
4. The prior manual scripts are untouched and available for recovery. Preserve committed imports, receipt mappings and acknowledgments. If database restoration is necessary, reconcile records added since the baseline and take copies of the current files before restoring both checkpoint databases. There is no hosted database rollback.

From an elevated shell, after both workers have stopped, restore the saved ACLs with `$ldCheckpoint` set to the verified recovery directory.

```powershell
$ldAclManifest = Join-Path $ldCheckpoint 'installation-acl-baseline.json'
foreach ($ldOriginal in (Get-Content -Raw -LiteralPath $ldAclManifest | ConvertFrom-Json)) {
    $ldAcl = Get-Acl -LiteralPath $ldOriginal.path
    $ldAcl.SetSecurityDescriptorSddlForm(
        $ldOriginal.sddl, [System.Security.AccessControl.AccessControlSections]::Access
    )
    Set-Acl -LiteralPath $ldOriginal.path -AclObject $ldAcl
}
```

Run `verify_fixtures.py --crm <path to crm_sync.py>` under the existing PostgreSQL virtual environment to exercise retry and recovery, receipt replay, capacity protection, single-instance locking, and alert acknowledgment across a database reopen. Fixture results are separate from live Windows and owner acceptance.

## Public source checkout

Initialize this package from the existing private recovery checkpoint. The legacy importer source is included here. Supply the original, hash-verified hosted inbox implementation and configuration from the private checkpoint. Store production credentials and databases outside this repository. The sample acceptance reference in this checkout is a fixture. Private production acceptance records remain in the operating directory.
