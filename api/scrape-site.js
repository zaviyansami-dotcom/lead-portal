export default async function handler(req, res) {
  const domain = String(req.query?.domain || '').trim().toLowerCase()
    .replace(/^(https?:\/\/)+/i, '').replace(/^www\./i, '').split(/[\/?#\s]/)[0].replace(/\.+$/, '');
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return res.status(400).json({ ok: false, error: 'Invalid domain' });

  const apiUrl = process.env.SCRAPE_API_URL;
  const apiKey = process.env.SCRAPE_API_KEY;
  const emails = new Set();
  const matchDom = e => e.endsWith(`@${domain}`) || e.endsWith(`.${domain}`);

  const addEmailsFromText = raw => {
    const cleaned = String(raw || '')
      .replace(/mailto:/gi, ' ')
      .replace(/\s*([at]|\(at\)|\{\s*at\s*\}|\sat\s)\s*/gi, '@')
      .replace(/\s*([dot]|\(dot\)|\{\s*dot\s*\}|\sdot\s)\s*/gi, '.');
    for (const m of cleaned.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || []) {
      const e = m.trim().toLowerCase().replace(/\.+$/, '');
      if (matchDom(e)) emails.add(e);
    }
  };

  async function fetchViaExternalApi(targetUrl) {
    if (!apiUrl || !apiKey) return null;
    const c = new AbortController(), t = setTimeout(() => c.abort(), 12000);
    try {
      const endpoint = `${apiUrl}?api_key=${encodeURIComponent(apiKey)}&url=${encodeURIComponent(targetUrl)}&render_js=true`;
      const r = await fetch(endpoint, { signal: c.signal });
      return r.ok ? await r.text() : null;
    } catch {
      return null;
    } finally {
      clearTimeout(t);
    }
  }

  async function fetchDirect(targetUrl) {
    const c = new AbortController(), t = setTimeout(() => c.abort(), 6000);
    try {
      const r = await fetch(targetUrl, { signal: c.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0' } });
      return r.ok ? await r.text() : null;
    } catch {
      return null;
    } finally {
      clearTimeout(t);
    }
  }

  const pages = [`https://${domain}`, `https://${domain}/contact`, `https://${domain}/about`];
  for (const p of pages) {
    const html = (await fetchViaExternalApi(p)) ?? (await fetchDirect(p));
    if (html) addEmailsFromText(html);
  }

  return res.status(200).json({ ok: true, alive: true, emails: [...emails], phones: [] });
}
