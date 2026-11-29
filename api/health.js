// GET /api/health
// Confirms the deployment is wired correctly WITHOUT revealing any secret values.
// Reports which env vars are present and whether Supabase, MTN and Orange actually respond.
//
// Optional: set HEALTH_CHECK_KEY in Vercel and call /api/health?key=... to gate access.

import * as mtn from './pay/_mtn.js';
import * as orange from './pay/_orange.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  // Optional access gate
  const gate = process.env.HEALTH_CHECK_KEY;
  if (gate && req.query?.key !== gate) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const env = {
    supabase_url: Boolean(process.env.SUPABASE_URL),
    supabase_service_key: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY),
    mtn_target_env: process.env.MTN_TARGET_ENV || 'sandbox',   // not secret — sandbox vs live
    mtn_auth: mtn.configured(),
    orange_auth: orange.configured(),
    pay_callback_base: process.env.PAY_CALLBACK_BASE || 'https://www.hartsdigitalhub.com',
    lead_notify_telegram: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID),
    lead_notify_email: Boolean(
      process.env.RESEND_API_KEY && process.env.LEAD_NOTIFY_TO && process.env.LEAD_NOTIFY_FROM
    )
  };

  const checks = { supabase: 'skipped', mtn: 'skipped', orange: 'skipped', lead_notify: 'skipped' };

  // A lead can still be captured with no notification channel, but nobody is told
  // about it until someone opens the database — worth flagging loudly.
  checks.lead_notify = (env.lead_notify_telegram || env.lead_notify_email)
    ? 'ok'
    : 'warn (no channel configured — leads are stored silently)';

  // Live check 1: Supabase reachable + authorized + tables exist
  if (env.supabase_url && env.supabase_service_key) {
    try {
      const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
      const [leadsRes, paymentsRes] = await Promise.all([
        fetch(`${process.env.SUPABASE_URL}/rest/v1/leads?limit=1`, {
          headers: { apikey: key, Authorization: `Bearer ${key}` }
        }),
        fetch(`${process.env.SUPABASE_URL}/rest/v1/payments?limit=1`, {
          headers: { apikey: key, Authorization: `Bearer ${key}` }
        })
      ]);
      checks.supabase = leadsRes.ok && paymentsRes.ok
        ? 'ok'
        : `fail (leads ${leadsRes.status}, payments ${paymentsRes.status})`;
    } catch (e) {
      checks.supabase = 'fail (unreachable)';
    }
  } else {
    checks.supabase = 'fail (env missing)';
  }

  // Live checks 2 and 3: each operator's credentials produce a usable token.
  // An operator with no credentials is "not configured": the shop refuses its
  // payments and points to WhatsApp, a known state rather than a failure.
  for (const [key, p] of [['mtn', mtn], ['orange', orange]]) {
    if (!p.configured()) { checks[key] = 'not configured'; continue; }
    try {
      checks[key] = (await p.getToken()) ? 'ok' : 'fail (no token)';
    } catch (e) {
      checks[key] = 'fail (auth rejected)';
    }
  }

  // Healthy = database up, at least one operator working, none failing.
  const payStates = [checks.mtn, checks.orange];
  const payOk = payStates.includes('ok') && payStates.every(s => s === 'ok' || s === 'not configured');
  const allGood = checks.supabase === 'ok' && payOk;
  return res.status(allGood ? 200 : 503).json({ ok: allGood, env, checks });
}
