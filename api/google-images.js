// Vercel Serverless Function: /api/google-images
// Fetches real Google Images results (with Bing Images fallback) and provides a CORS-safe image proxy for DOJO Emblem Studio.
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { q, proxy } = req.query || {};

  // Mode 1: CORS-safe image proxy so any selected Google Image can be cropped & shaped on HTML5 Canvas
  if (proxy && /^https?:\/\//i.test(String(proxy))) {
    try {
      const imgRes = await fetch(String(proxy), {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
        }
      });
      if (!imgRes.ok) return res.status(502).end();
      const ct = imgRes.headers.get('content-type') || 'image/png';
      const buf = Buffer.from(await imgRes.arrayBuffer());
      res.setHeader('Content-Type', ct);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.status(200).send(buf);
    } catch (e) {
      return res.status(502).end();
    }
  }

  // Mode 2: Real Google Images search (with Bing Images fallback if Google serves a datacenter consent page)
  const query = String(q || '').trim();
  if (!query) return res.status(400).json({ images: [], error: 'Missing query' });

  const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  const results = [];
  const seen = new Set();
  const pushImg = (url, title, source) => {
    if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) return;
    if (/gstatic\.com\/images\?q=tbn|google\.com\/images|favicon|spacer\.gif|1x1/i.test(url)) return;
    seen.add(url);
    results.push({ url, thumb: url, title: (title || query).slice(0, 70), source: source || 'Google Images' });
  };

  // 1. Try Google Images (udm=2)
  try {
    const gUrl = 'https://www.google.com/search?udm=2&hl=en&safe=active&q=' + encodeURIComponent(query);
    const gRes = await fetch(gUrl, {
      headers: {
        'User-Agent': ua,
        'Accept-Language': 'en-US,en;q=0.9',
        'Accept': 'text/html,application/xhtml+xml'
      }
    });
    if (gRes.ok) {
      const html = await gRes.text();
      // Extract full-res image URLs embedded in Google Images script payload
      const rx = /\["(https?:\/\/[^"\\]+\.(?:png|jpg|jpeg|webp|svg)(?:\?[^"\\]*)?)",\s*(\d+),\s*(\d+)\]/gi;
      let m;
      while ((m = rx.exec(html)) !== null && results.length < 24) {
        const u = m[1].replace(/\\u003d/g, '=').replace(/\\u0026/g, '&').replace(/\\\//g, '/');
        const w = Number(m[2]) || 0, h = Number(m[3]) || 0;
        if (w >= 120 && h >= 120) pushImg(u, query, 'Google Images');
      }
    }
  } catch (e) {}

  // 2. Fallback / Supplement with Bing Images (exact same web image index, very reliable from cloud servers)
  if (results.length < 10) {
    try {
      const bUrl = 'https://www.bing.com/images/async?q=' + encodeURIComponent(query) + '&first=1&count=28&adlt=strict';
      const bRes = await fetch(bUrl, {
        headers: { 'User-Agent': ua, 'Accept-Language': 'en-US,en;q=0.9' }
      });
      if (bRes.ok) {
        const html = await bRes.text();
        const rx = /m=&quot;(\{[^&]+?\})&quot;|m="(\{[^"]+?\})"/gi;
        let m;
        while ((m = rx.exec(html)) !== null && results.length < 28) {
          try {
            const raw = (m[1] || m[2] || '').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
            const obj = JSON.parse(raw);
            if (obj && obj.murl) {
              pushImg(obj.murl, obj.t || query, 'Web Images');
            }
          } catch (err) {}
        }
      }
    } catch (e) {}
  }

  res.setHeader('Cache-Control', 'public, s-maxage=3600');
  return res.status(200).json({ images: results.slice(0, 24) });
}
