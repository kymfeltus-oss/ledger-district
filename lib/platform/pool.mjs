// Dedicated connection for the platform: role ld_platform_web, direct (non-pooler) Neon host, TLS verified.
import pg from 'pg';
let pool;
export function platformConnect(e = process.env) {
  if (!pool) {
    pool = new pg.Pool({ host: e.LD_PROD_DB_HOST, port: 5432, database: 'ledgerdistrict_production', user: 'ld_platform_web',
      password: e.LD_PLATFORM_DB_PASSWORD, ssl: { rejectUnauthorized: true }, max: 3, connectionTimeoutMillis: 10000,
      idleTimeoutMillis: 10000, statement_timeout: 15000 });
    pool.on('error', () => {});
  }
  return () => pool.connect();
}
