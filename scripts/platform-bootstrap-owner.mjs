// Prints the one-time SQL that creates the first Command Center owner invitation.
// Run it yourself as the database owner (Neon SQL editor); this script never connects anywhere.
//   node scripts/platform-bootstrap-owner.mjs owner@example.com "Full Name"
import { token, tokenHash } from '../lib/platform/auth.mjs';
const [email, name] = process.argv.slice(2);
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name) {
  console.error('Usage: node scripts/platform-bootstrap-owner.mjs <email> "<full name>"');
  process.exit(1);
}
const invite = token();
const q = (s) => "'" + s.replaceAll("'", "''") + "'";
console.log('-- 1. Run in the Neon SQL editor as the database owner:');
console.log(`SELECT ledger_district.platform_bootstrap_owner(${q(email.toLowerCase())}, ${q(name)}, ${q(tokenHash(invite))});`);
console.log('\n-- 2. Within 24 hours, open this link yourself (keep it private; it is single-use):');
console.log(`https://www.ledgerdistrict.com/platform#invite=${invite}`);
