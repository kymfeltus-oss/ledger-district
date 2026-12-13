export function ownerEmailAlertsEnabled(env = process.env) {
  return env.LD_OWNER_EMAIL_ALERTS_ENABLED !== 'false';
}
