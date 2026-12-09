import assert from 'node:assert/strict';
import test from 'node:test';
import { parseStatement, redactedFindings, purgeWorkingData } from '../public/diagnostic-scanner.mjs';

test('parses monthly 12-column statements and reconciliation exceptions', () => {
  const header = 'Account,' + Array.from({length: 12}, (_, i) => `2026-${String(i+1).padStart(2,'0')}`).join(',');
  const text = [
    header,
    'Revenue,' + Array(12).fill('120').join(','),
    'Cost of Revenue,' + Array(12).fill('40').join(','),
    'Operating Expenses,' + Array(12).fill('30').join(','),
    'Net Income,' + Array(12).fill('50').join(','),
  ].join('\n');
  const report = parseStatement(text);
  assert.equal(report.monthly, true);
  assert.equal(report.periods, 12);
  assert.equal(report.breaches.length, 0);
  assert.equal(report.coverage, 67);
});

test('uses single-column fallback and detects a deterministic mismatch', () => {
  const report = parseStatement([
    'Account,Amount',
    'Revenue,100',
    'Cost of Revenue,40',
    'Operating Expenses,20',
    'Net Income,50',
  ].join('\n'));
  assert.equal(report.monthly, false);
  assert.equal(report.periods, 1);
  assert.deepEqual(report.breaches, [1]);
  assert.equal(report.coverage, 67);
});

test('supports 1-column and 12-period bounds and redacts fiscal details', () => {
  const report = parseStatement('Revenue,100\nCost of Revenue,40\nOperating Expenses,20\nNet Income,40');
  const findings = redactedFindings(report, { year: 'Fiscal Year (Non-Dec 31 Year-End)', basis: 'Cash Basis' });
  assert.equal(report.periods, 1);
  assert.equal(report.breaches.length, 0);
  assert.deepEqual(findings.slice(0, 4), [
    'Statement format: Single-column fallback',
    'Periods: 1',
    'Evidence coverage: 67%',
    'Reconciliation exceptions: 0',
  ]);
  assert.equal(findings[4], 'Fiscal year: Fiscal Year (Non-Dec 31 Year-End)');
  assert.equal(findings[5], 'Accounting basis: Cash Basis');
});

test('purges the working textarea value', () => {
  const target = { value: 'Revenue,100' };
  assert.deepEqual(purgeWorkingData(target), { state: null, text: '' });
  assert.equal(target.value, '');
});
