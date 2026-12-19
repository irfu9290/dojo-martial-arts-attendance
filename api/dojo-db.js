// Vercel Serverless Cloud Database API for DOJO Martial Arts Attendance App
// Works 100% FREE with EITHER:
//   1) Upstash Redis / Vercel KV (1-click free in Vercel -> Storage -> Upstash Redis)
//      Env vars auto-set by Vercel: UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN
//      (or KV_REST_API_URL + KV_REST_API_TOKEN)
//   2) Firebase Realtime Database (100% free Spark Plan, no credit card)
//      Env var: FIREBASE_DB_URL (e.g. https://your-project-default-rtdb.firebaseio.com)
//      Optional: FIREBASE_DB_SECRET

const DB_KEY = 'dojo_cloud_db_v2';

function getProvider() {
  const upUrl = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
  const upTok = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
  if (upUrl && upTok) {
    return { type: 'upstash', url: upUrl.replace(/\/+$/, ''), token: upTok };
  }
  const fbUrl = process.env.FIREBASE_DB_URL || '';
  if (fbUrl) {
    return { type: 'firebase', url: fbUrl.replace(/\/+$/, ''), secret: process.env.FIREBASE_DB_SECRET || '' };
  }
  return null;
}

async function readCloudDB(provider) {
  if (provider.type === 'upstash') {
    const r = await fetch(`${provider.url}/get/${encodeURIComponent(DB_KEY)}`, {
      headers: { Authorization: `Bearer ${provider.token}` }
    });
    if (!r.ok) throw new Error('Upstash read error ' + r.status);
    const data = await r.json();
    if (!data || !data.result) return { accts: [] };
    const parsed = typeof data.result === 'string' ? JSON.parse(data.result) : data.result;
    return parsed && Array.isArray(parsed.accts) ? parsed : { accts: [] };
  }
  if (provider.type === 'firebase') {
    const authQ = provider.secret ? `?auth=${encodeURIComponent(provider.secret)}` : '';
    const r = await fetch(`${provider.url}/${DB_KEY}.json${authQ}`);
    if (!r.ok) throw new Error('Firebase read error ' + r.status);
    const parsed = await r.json();
    if (!parsed) return { accts: [] };
    if (Array.isArray(parsed.accts)) return parsed;
    if (parsed.accts && typeof parsed.accts === 'object') {
      return { accts: Object.values(parsed.accts).filter(Boolean) };
    }
    return { accts: [] };
  }
  return { accts: [] };
}

async function writeCloudDB(provider, dbObj) {
  if (provider.type === 'upstash') {
    const r = await fetch(`${provider.url}/set/${encodeURIComponent(DB_KEY)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${provider.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(JSON.stringify(dbObj))
    });
    if (!r.ok) throw new Error('Upstash write error ' + r.status);
    return true;
  }
  if (provider.type === 'firebase') {
    const authQ = provider.secret ? `?auth=${encodeURIComponent(provider.secret)}` : '';
    const r = await fetch(`${provider.url}/${DB_KEY}.json${authQ}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(dbObj)
    });
    if (!r.ok) throw new Error('Firebase write error ' + r.status);
    return true;
  }
  return false;
}

function mergeAccounts(existingAccts, incomingAccts) {
  const byId = new Map();
  (Array.isArray(existingAccts) ? existingAccts : []).forEach(a => {
    if (a && a.id) byId.set(a.id, a);
  });
  (Array.isArray(incomingAccts) ? incomingAccts : []).forEach(inc => {
    if (!inc || !inc.id) return;
    const prev = byId.get(inc.id);
    if (!prev) {
      byId.set(inc.id, inc);
    } else {
      // Non-destructive merge: preserve existing fields & merge updated data cleanly
      byId.set(inc.id, Object.assign({}, prev, inc, {
        teacher: Object.assign({}, prev.teacher || {}, inc.teacher || {}),
        att: Object.assign({}, prev.att || {}, inc.att || {}),
        rem: Object.assign({}, prev.rem || {}, inc.rem || {}),
        presence: Object.assign({}, prev.presence || {}, inc.presence || {})
      }));
    }
  });
  return Array.from(byId.values());
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const provider = getProvider();
  if (!provider) {
    return res.status(200).json({
      ok: false,
      configured: false,
      error: 'Cloud database not connected yet. Add free Upstash Redis in Vercel Storage or set FIREBASE_DB_URL.'
    });
  }

  try {
    if (req.method === 'GET') {
      const db = await readCloudDB(provider);
      return res.status(200).json({ ok: true, configured: true, provider: provider.type, db });
    }

    if (req.method === 'POST') {
      let body = req.body;
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch (e) { body = {}; }
      }
      const incoming = (body && body.db && Array.isArray(body.db.accts))
        ? body.db.accts
        : (body && body.acct ? [body.acct] : []);

      const current = await readCloudDB(provider);
      const merged = { accts: mergeAccounts(current.accts, incoming), updatedAt: Date.now() };
      await writeCloudDB(provider, merged);
      return res.status(200).json({
        ok: true,
        configured: true,
        provider: provider.type,
        count: merged.accts.length
      });
    }

    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  } catch (err) {
    return res.status(500).json({ ok: false, configured: true, error: String(err && err.message || err) });
  }
};
