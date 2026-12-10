import { productionPool } from '../website-inquiry/db.mjs';

const statements = {
  start: 'SELECT ledger_district.live_checkout_start($1::uuid,$2::text,$3::text,$4::text,$5::uuid,$6::text) AS result',
  order: 'SELECT ledger_district.live_checkout_order($1::uuid) AS result',
  bind: 'SELECT ledger_district.live_checkout_bind($1::uuid,$2::text) AS result',
  reconcile: 'SELECT ledger_district.live_checkout_reconcile($1::uuid,$2::text,$3::text,$4::text,$5::text,$6::integer,$7::text) AS result',
  beginMail: 'SELECT ledger_district.live_checkout_begin_mail($1::uuid) AS result',
  sent: 'SELECT ledger_district.live_checkout_mail_sent($1::uuid,$2::text) AS result',
  slots: 'SELECT ledger_district.live_checkout_slots() AS result',
};

export function checkoutStore(client = productionPool()) {
  return Object.fromEntries(Object.entries(statements).map(([method, sql]) => [method, async (...args) => {
    const result = await client.query(sql, args);
    return result.rows[0]?.result ?? null;
  }]));
}
