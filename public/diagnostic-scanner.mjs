export function parseStatement(text) {
  const rows = String(text).replace(/\r/g, '').split('\n').map(line => line.trim()).filter(Boolean).map(line => {
    if (line.includes('\t')) return line.split('\t').map(value => value.trim());
    const values = [];
    let current = '', quoted = false;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') {
        if (quoted && line[i + 1] === '"') { current += '"'; i++; }
        else quoted = !quoted;
      } else if (char === ',' && !quoted) {
        values.push(current.trim()); current = '';
      } else current += char;
    }
    values.push(current.trim());
    return values;
  }).filter(row => row.length >= 2);
  if (!rows.length) throw new Error('Enter at least one statement row.');
  const header = rows[0].map(value => value.toLowerCase());
  const monthly = header.slice(1).filter(value =>
    /^[0-9]{4}$/.test(value) ||
    /^[0-9]{4}-[0-9]{1,2}$/.test(value) ||
    /^[0-9]{1,2}\/[0-9]{1,2}\/[0-9]{2,4}$/.test(value) ||
    /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(value) ||
    /^month/i.test(value)
  ).length;
  const values = new Map();
  const columns = Math.min(12, monthly ? header.length - 1 : 1);
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r], label = (row[0] || '').trim().toLowerCase();
    if (r === 0 && monthly) continue;
    if (!label || /^(account|category|line item|period|month)$/.test(label)) continue;
    if (monthly) {
      for (let c = 1; c < row.length && c <= columns; c++) {
        const n = Number(String(row[c]).replace(/[$,%\s,]/g, '').replace(/^\((.*)\)$/, '-$1'));
        if (Number.isFinite(n) && n >= -1e15 && n <= 1e15) {
          if (!values.has(label)) values.set(label, []);
          values.get(label)[c - 1] = n;
        }
      }
    } else {
      const n = Number(String(row[1] || '').replace(/[$,%\s,]/g, '').replace(/^\((.*)\)$/, '-$1'));
      if (Number.isFinite(n) && n >= -1e15 && n <= 1e15) values.set(label, [n]);
    }
  }
  if (!values.size) throw new Error('No numeric values were recognized.');
  const find = terms => {
    for (const [label, data] of values) if (terms.some(term => label.includes(term))) return data;
    return null;
  };
  const revenue = find(['revenue', 'sales', 'income']) || [0];
  const cogs = find(['cost of revenue', 'cost of goods sold', 'cost of sales', 'direct costs']) || [0];
  const opex = find(['operating expense', 'operating expenses', 'sga', 'overhead']) || [0];
  const net = find(['net income', 'net earnings', 'net profit']) || [0];
  const recognized = [['Revenue', revenue], ['Cost of revenue', cogs], ['Operating expenses', opex], ['Net income', net]]
    .filter(([, data]) => data && data.some(n => n !== 0));
  const periods = Math.min(12, Math.max(1, columns, revenue.length, cogs.length, opex.length, net.length));
  const breaches = [];
  for (let i = 0; i < periods; i++) {
    const r = Number(revenue[i] || 0), c = Number(cogs[i] || 0), o = Number(opex[i] || 0), n = Number(net[i] || 0);
    if (revenue[i] != null && cogs[i] != null && opex[i] != null && net[i] != null &&
        Math.abs(n - (r - c - o)) > 0.01) breaches.push(i + 1);
  }
  const coverage = Math.min(100, Math.round(recognized.length / 6 * 100));
  return { periods, monthly: monthly > 0, recognized, breaches, coverage, revenue, cogs, opex, net };
}

export function redactedFindings(report, profile) {
  return [
    `Statement format: ${report.monthly ? 'Monthly columns' : 'Single-column fallback'}`,
    `Periods: ${report.periods}`,
    `Evidence coverage: ${report.coverage}%`,
    `Reconciliation exceptions: ${report.breaches.length}`,
    `Fiscal year: ${profile?.year || 'Not supplied'}`,
    `Accounting basis: ${profile?.basis || 'Not supplied'}`,
  ];
}

export function purgeWorkingData(target) {
  if (target && typeof target.value === 'string') target.value = '';
  return { state: null, text: '' };
}

globalThis.DiagnosticScanner = { parseStatement, redactedFindings, purgeWorkingData };
