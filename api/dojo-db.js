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

function safeParseJsonDeep(raw) {
  let val = raw;
  // Unwrap single or accidentally double-encoded JSON strings safely
  for (let i = 0; i < 4 && typeof val === 'string'; i++) {
    try {
      val = JSON.parse(val);
    } catch (e) {
      break;
    }
  }
  return val;
}

async function readCloudDB(provider) {
  if (provider.type === 'upstash') {
    const r = await fetch(`${provider.url}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${provider.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(['GET', DB_KEY])
    });
    if (!r.ok) throw new Error('Upstash read error ' + r.status);
    const data = await r.json();
    if (data && data.error) throw new Error('Upstash GET error: ' + data.error);
    if (!data || !data.result) return { accts: [] };
    const parsed = safeParseJsonDeep(data.result);
    return parsed && typeof parsed === 'object' && Array.isArray(parsed.accts) ? parsed : { accts: [] };
  }
  if (provider.type === 'firebase') {
    const authQ = provider.secret ? `?auth=${encodeURIComponent(provider.secret)}` : '';
    const r = await fetch(`${provider.url}/${DB_KEY}.json${authQ}`);
    if (!r.ok) throw new Error('Firebase read error ' + r.status);
    const parsed = safeParseJsonDeep(await r.json());
    if (!parsed || typeof parsed !== 'object') return { accts: [] };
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
    // Official Upstash REST command format: POST / with ["SET", key, jsonString]
    const r = await fetch(`${provider.url}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${provider.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(['SET', DB_KEY, JSON.stringify(dbObj)])
    });
    if (!r.ok) {
      const txt = await r.text().catch(() => '');
      throw new Error('Upstash write error ' + r.status + (txt ? ': ' + txt.slice(0, 120) : ''));
    }
    const data = await r.json().catch(() => ({}));
    if (data && data.error) throw new Error('Upstash SET error: ' + data.error);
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

function countStudents(accts) {
  return (Array.isArray(accts) ? accts : []).reduce((n, a) => n + ((a && Array.isArray(a.students)) ? a.students.length : 0), 0);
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
      return res.status(200).json({
        ok: true,
        configured: true,
        provider: provider.type,
        accountCount: db.accts.length,
        studentCount: countStudents(db.accts),
        db
      });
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
        accountCount: merged.accts.length,
        studentCount: countStudents(merged.accts)
      });
    }

    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  } catch (err) {
    return res.status(500).json({ ok: false, configured: true, error: String(err && err.message || err) });
  }
};
