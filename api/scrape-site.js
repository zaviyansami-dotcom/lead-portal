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
    '/fr/contact',
    '/en/contact',
    '/about',
    '/about-us',
    '/team',
    '/agency',
    '/get-in-touch',
    '/reach-us',
    '/support',
    '/legal',
    '/mentions-legales'
  ];

  const baseOrigins = [
    `https://${domain}`,
    `https://www.${domain}`,
    `http://${domain}`,
    `http://www.${domain}`
  ];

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

  function decodeHtmlEntities(str) {
    return String(str || '')
      .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'");
  }

  function addIfValidEmail(candidate) {
    if (!candidate) return;
    let e = decodeURIComponent(String(candidate))
      .trim()
      .toLowerCase()
      .replace(/^mailto:/i, '')
      .split('?')[0]
      .replace(/^[^a-z0-9._%+-]+|[^a-z0-9.]+$/g, '');

    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(e)) return;

    if (
      e.endsWith('.png') ||
      e.endsWith('.jpg') ||
      e.endsWith('.jpeg') ||
      e.endsWith('.gif') ||
      e.endsWith('.svg') ||
      e.endsWith('.webp') ||
      e.endsWith('.woff2') ||
      e.includes('example.com') ||
      e.includes('sentry.io') ||
      e.includes('wixpress.com') ||
      e.includes('domain.com')
    ) {
      return;
    }

    emailSet.add(e);
  }

  function extractFromHtml(rawHtml) {
    if (!rawHtml) return;
    const html = decodeHtmlEntities(rawHtml);

    // 1. Cloudflare protected emails (data-cfemail)
    const cfMatches = html.matchAll(/data-cfemail=["']([0-9a-fA-F]+)["']/gi);
    for (const m of cfMatches) {
      addIfValidEmail(decodeCfEmail(m[1]));
    }

    // 2. mailto: links
    const mailtoMatches = html.matchAll(/mailto:([^"'?\s<>#]+)/gi);
    for (const m of mailtoMatches) {
      addIfValidEmail(m[1]);
    }

    // 3. Normalized visible text & obfuscated emails (name [at] domain [dot] com)
    const normalizedText = html
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s*(\[at\]|\(at\)|\{\s*at\s*\}|\sat\s)\s*/gi, '@')
      .replace(/\s*(\[dot\]|\(dot\)|\{\s*dot\s*\}|\sdot\s)\s*/gi, '.');

    const textEmailMatches = normalizedText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
    for (const raw of textEmailMatches) {
      addIfValidEmail(raw);
    }

    // 4. Raw HTML / JSON / script strings scan (for emails in embedded data)
    const rawEmailMatches = html.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
    for (const raw of rawEmailMatches) {
      addIfValidEmail(raw);
    }

    // 5. Phone numbers (tel: links)
    const telMatches = html.matchAll(/tel:([+0-9()\-\s]{7,22})/gi);
    for (const m of telMatches) {
      const p = m[1].replace(/\s+/g, '').trim();
      if (/^\+?[0-9()-]{7,20}$/.test(p)) phoneSet.add(p);
    }
  }

  function discoverSubUrls(html, origin) {
    const discovered = new Set();
    if (!html) return [];
    const hrefMatches = html.matchAll(/href=["']([^"'#]+)["']/gi);
    const keywords = /(contact|about|team|agency|staff|people|reach|touch|support|help|legal|mentions|impressum|info)/i;

    for (const m of hrefMatches) {
      const rawHref = decodeHtmlEntities(m[1]).trim();
      if (!rawHref || rawHref.startsWith('mailto:') || rawHref.startsWith('tel:') || rawHref.startsWith('javascript:')) {
        continue;
      }
      try {
        const resolved = new URL(rawHref, origin);
        const host = resolved.hostname.replace(/^www\./i, '').toLowerCase();
        if (host === domain && keywords.test(resolved.pathname)) {
          discovered.add(`${resolved.origin}${resolved.pathname}`);
        }
      } catch {
        // Ignore malformed URLs
      }
      if (discovered.size >= 12) break;
    }
    return [...discovered];
  }

  async function fetchPageHtml(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6500);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        redirect: 'follow',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7'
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

  let homeHtml = null;
  for (const origin of baseOrigins) {
    const html = await fetchPageHtml(origin);
    if (html) {
      workingOrigin = origin;
      homeHtml = html;
      extractFromHtml(html);
      break;
    }
  }

  if (!workingOrigin) {
    return res.status(200).json({ ok: true, alive: false, emails: [], phones: [] });
  }

  const staticSubUrls = pathsToCheck.slice(1).map((p) => `${workingOrigin}${p}`);
  const dynamicSubUrls = discoverSubUrls(homeHtml, workingOrigin);
  const allSubUrls = [...new Set([...staticSubUrls, ...dynamicSubUrls])];

  const subHtmlList = await Promise.all(allSubUrls.map((u) => fetchPageHtml(u)));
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
