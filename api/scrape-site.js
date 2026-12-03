export default async function handler(req, res) {
  const rawDomain = String((req.query && req.query.domain) || '').trim().toLowerCase();
  const domain = rawDomain
    .replace(/^(https?:\/\/)+/i, '')
    .replace(/^www\./i, '')
    .split(/[\/?#\s]/)[0]
    .replace(/\.+$/, '');

  if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
    return res.status(400).json({ ok: false, error: 'Invalid domain' });
  }

  const pathsToCheck = [
    '',
    '/contact',
    '/contact-us',
    '/about',
    '/about-us',
    '/get-in-touch',
    '/reach-us',
    '/support'
  ];

  const baseOrigins = [`https://${domain}`, `https://www.${domain}`, `http://${domain}`];
  let workingOrigin = null;
  const emailSet = new Set();
  const phoneSet = new Set();

  function decodeCfEmail(hex) {
    try {
      let out = '';
      const key = parseInt(hex.substr(0, 2), 16);
      for (let i = 2; i < hex.length; i += 2) {
        const charCode = parseInt(hex.substr(i, 2), 16) ^ key;
        out += String.fromCharCode(charCode);
      }
      return out.toLowerCase();
    } catch {
      return '';
    }
  }

  function extractFromHtml(html) {
    if (!html) return;

    // 1. Cloudflare protected emails (data-cfemail)
    const cfMatches = html.matchAll(/data-cfemail=["']([0-9a-fA-F]+)["']/gi);
    for (const m of cfMatches) {
      const decoded = decodeCfEmail(m[1]);
      if (decoded && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(decoded)) {
        emailSet.add(decoded);
      }
    }

    // 2. mailto: links
    const mailtoMatches = html.matchAll(/mailto:([^"'?\s<>]+)/gi);
    for (const m of mailtoMatches) {
      const clean = decodeURIComponent(m[1]).trim().toLowerCase();
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
        emailSet.add(clean);
      }
    }

    // 3. Obfuscated emails like name [at] domain [dot] com
    const normalizedText = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/\s*(\[at\]|\(at\)|\sat\s)\s*/gi, '@')
      .replace(/\s*(\[dot\]|\(dot\)|\sdot\s)\s*/gi, '.');

    // 4. Standard & de-obfuscated emails
    const emailMatches = normalizedText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
    for (const raw of emailMatches) {
      const e = raw.trim().toLowerCase().replace(/\.+$/, '');
      if (
        !e.endsWith('.png') &&
        !e.endsWith('.jpg') &&
        !e.endsWith('.jpeg') &&
        !e.endsWith('.gif') &&
        !e.endsWith('.svg') &&
        !e.endsWith('.webp') &&
        !e.includes('example.com') &&
        !e.includes('sentry.io') &&
        !e.includes('wixpress.com')
      ) {
        emailSet.add(e);
      }
    }

    // 5. Phone numbers (tel: links & formatted numbers)
    const telMatches = html.matchAll(/tel:([+0-9()\-\s]{7,22})/gi);
    for (const m of telMatches) {
      const p = m[1].replace(/\s+/g, '').trim();
      if (/^\+?[0-9()-]{7,20}$/.test(p)) phoneSet.add(p);
    }
  }

  async function fetchPageHtml(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        redirect: 'follow',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9'
        }
      });
      clearTimeout(timer);
      if (!response.ok) return null;
      return await response.text();
    } catch {
      clearTimeout(timer);
      return null;
    }
  }

  // Find working origin first
  for (const origin of baseOrigins) {
    const homeHtml = await fetchPageHtml(origin);
    if (homeHtml) {
      workingOrigin = origin;
      extractFromHtml(homeHtml);
      break;
    }
  }

  if (!workingOrigin) {
    return res.status(200).json({ ok: true, alive: false, emails: [], phones: [] });
  }

  // Scan all contact/about subpages in parallel
  const subUrls = pathsToCheck.slice(1).map((p) => `${workingOrigin}${p}`);
  const subHtmlList = await Promise.all(subUrls.map((u) => fetchPageHtml(u)));
  for (const pageHtml of subHtmlList) {
    if (pageHtml) extractFromHtml(pageHtml);
  }

  return res.status(200).json({
    ok: true,
    alive: true,
    emails: [...emailSet],
    phones: [...phoneSet]
  });
}
