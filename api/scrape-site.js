export default async function handler(req, res) {
  const domain = String(req.query?.domain || '').trim().toLowerCase()
    .replace(/^(https?:\/\/)+/i, '').replace(/^www\./i, '').split(/[\/?#\s]/)[0].replace(/\.+$/, '');
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return res.status(400).json({ ok: false, error: 'Invalid domain' });

  const origins = [`https://${domain}`, `https://www.${domain}`, `http://${domain}`, `http://www.${domain}`];
  const emails = new Set(), phones = new Set();
  const paths = ['', '/contact', '/contact-us', '/kontakt', '/om-os', '/about', '/about-us', '/team', '/karriere', '/careers', '/cases', '/support', '/legal'];

  const matchDom = e => e.endsWith(`@${domain}`) || e.endsWith(`.${domain}`);
  const decEntities = s => String(s || '')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;/gi, "'");

  const decCf = hex => {
    try {
      const k = parseInt(hex.slice(0, 2), 16);
      let o = '';
      for (let i = 2; i < hex.length; i += 2) o += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ k);
      return o.toLowerCase();
    } catch { return ''; }
  };

  const addEmail = raw => {
    const e = decodeURIComponent(String(raw || '')).trim().toLowerCase()
      .replace(/^mailto:/i, '').split('?')[0].replace(/^[^a-z0-9._%+-]+|[^a-z0-9.]+$/g, '');
    if (/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(e) && matchDom(e)) emails.add(e);
  };

  const addPhone = raw => {
    const clean = String(raw || '').replace(/^tel:/i, '').replace(/[^\d+]/g, '');
    const digits = clean.replace(/\D/g, '');
    if (digits.length >= 7 && digits.length <= 15) phones.add(clean);
  };

  const parseHtml = raw => {
    if (!raw) return;
    const h = decEntities(raw);
    for (const m of h.matchAll(/data-cfemail=["']([0-9a-f]+)["']/gi)) addEmail(decCf(m[1]));
    for (const m of h.matchAll(/mailto:([^"'?\s<>#]+)/gi)) addEmail(m[1]);
    for (const m of h.matchAll(/tel:([+0-9()\-\s]{7,25})/gi)) addPhone(m[1]);

    const txt = h.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
      .replace(/\s*(\[at\]|\(at\)|\{\s*at\s*\}|\sat\s)\s*/gi, '@')
      .replace(/\s*(\[dot\]|\(dot\)|\{\s*dot\s*\}|\sdot\s)\s*/gi, '.');

    for (const e of [
      ...(txt.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || []),
      ...(h.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [])
    ]) addEmail(e);

    for (const m of txt.matchAll(/(?:\+|00)?\d[\d\s().-]{6,18}\d/g)) {
      const candidate = m[0].trim();
      if (!/^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/.test(candidate)) addPhone(candidate);
    }
  };

  const getHtml = async url => {
    const c = new AbortController(), t = setTimeout(() => c.abort(), 5000);
    try {
      const r = await fetch(url, { signal: c.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'text/html,*/*;q=0.8' } });
      return r.ok ? await r.text() : null;
    } catch { return null; } finally { clearTimeout(t); }
  };

  let base = null, home = '';
  for (const o of origins) {
    const html = await getHtml(o);
    if (html) { base = o; home = html; parseHtml(html); break; }
  }
  if (!base) return res.status(200).json({ ok: true, alive: false, emails: [], phones: [] });

  const subUrls = new Set(paths.slice(1).map(p => `${base}${p}`));
  for (const m of home.matchAll(/href=["']([^"'#]+)["']/gi)) {
    const raw = decEntities(m[1]).trim();
    if (!raw || /^(mailto:|tel:|javascript:)/i.test(raw)) continue;
    try {
      const u = new URL(raw, base);
      if (u.hostname.replace(/^www\./i, '').toLowerCase() === domain && subUrls.size < 20) subUrls.add(`${u.origin}${u.pathname}`);
    } catch {}
  }

  (await Promise.all([...subUrls].map(getHtml))).forEach(parseHtml);
  return res.status(200).json({ ok: true, alive: true, emails: [...emails], phones: [...phones] });
}
