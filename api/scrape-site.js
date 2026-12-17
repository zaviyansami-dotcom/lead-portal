export default async function handler(req, res) {
  const domain = String(req.query?.domain || "")
    .trim()
    .toLowerCase()
    .replace(/^(https?:\/\/)+/i, "")
    .replace(/^www\./i, "")
    .split(/[\/?#\s]/)[0]
    .replace(/\.+$/, "");

  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
    return res.status(400).json({ ok: false, error: "Invalid domain" });
  }

  const origins = [
    `https://${domain}`,
    `https://www.${domain}`,
    `http://${domain}`,
    `http://www.${domain}`
  ];

  const emails = new Set();
  const phones = new Set();
  const paths = [
    "", "/contact", "/contact-us", "/kontakt", "/om-os",
    "/about", "/about-us", "/team", "/karriere", "/careers",
    "/cases", "/support", "/legal"
  ];

  const blockedDomains = [
    "sentry-next.wixpress.com",
    "sentry.wixpress.com",
    "wixpress.com",
    "sentry.io",
    "example.com",
    "example.org",
    "example.net",
    "domain.com",
    "yourdomain.com",
    "yourbusiness.com",
    "company.com",
    "email.com",
    "test.com",
    "localhost",
    "mailinator.com",
    "tempmail.com",
    "10minutemail.com",
    "trashmail.com",
    "yopmail.com"
  ];

  const isJunkEmail = (email) => {
    const e = String(email || "").trim().toLowerCase();
    if (!e || !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(e)) return true;
    if (/^(noreply|no-reply|donotreply|do-not-reply|mailer-daemon|postmaster|bounce|bounces|autoresponder|daemon|example|test|you|yourname|name|email|user|username)@/i.test(e)) {
      return true;
    }
    const [localPart = "", domainPart = ""] = e.split("@");
    if (blockedDomains.some((d) => domainPart === d || domainPart.endsWith("." + d))) {
      return true;
    }
    if (/^[0-9a-f]{24,64}$/i.test(localPart) || /@[0-9]+px/i.test(e) || /@[23]x/i.test(e)) {
      return true;
    }
    if (/\.(avif|png|jpe?g|gif|svg|webp|ico|bmp|tiff|css|js|woff2?|ttf|eot|map|mp4|pdf)$/i.test(e)) {
      return true;
    }
    return false;
  };

  const decEntities = (s) =>
    String(s || "")
      .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d))
      .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'");

  const decCf = (hex) => {
    try {
      const k = parseInt(hex.slice(0, 2), 16);
      let o = "";
      for (let i = 2; i < hex.length; i += 2) {
        o += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ k);
      }
      return o.toLowerCase();
    } catch {
      return "";
    }
  };

  const addEmail = (raw) => {
    const e = decodeURIComponent(String(raw || ""))
      .trim()
      .toLowerCase()
      .replace(/^mailto:/i, "")
      .split("?")[0]
      .replace(/^[^a-z0-9._%+-]+|[^a-z0-9.]+$/g, "");
    if (!isJunkEmail(e)) emails.add(e);
  };

  const parseHtml = (raw) => {
    if (!raw) return;
    const h = decEntities(raw);
    for (const m of h.matchAll(/data-cfemail=["']([0-9a-f]+)["']/gi)) addEmail(decCf(m[1]));
    for (const m of h.matchAll(/mailto:([^"'?\s<>#]+)/gi)) addEmail(m[1]);

    const txt = h
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s*(\[at\]|\(at\)|\{\s*at\s*\}|\sat\s)\s*/gi, "@")
      .replace(/\s*(\[dot\]|\(dot\)|\{\s*dot\s*\}|\sdot\s)\s*/gi, ".");

    for (const e of [
      ...(txt.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || []),
      ...(h.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [])
    ]) {
      addEmail(e);
    }

    for (const m of h.matchAll(/tel:([+0-9()\-\s]{7,22})/gi)) {
      const p = m[1].replace(/\s+/g, "").trim();
      if (/^\+?[0-9()-]{7,20}$/.test(p)) phones.add(p);
    }
  };

  const getHtml = async (url) => {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), 5000);
    try {
      const r = await fetch(url, {
        signal: c.signal,
        redirect: "follow",
        headers: { "User-Agent": "Mozilla/5.0", Accept: "text/html,*/*;q=0.8" }
      });
      return r.ok ? await r.text() : null;
    } catch {
      return null;
    } finally {
      clearTimeout(t);
    }
  };

  let base = null;
  let home = "";
  for (const o of origins) {
    const html = await getHtml(o);
    if (html) {
      base = o;
      home = html;
      parseHtml(html);
      break;
    }
  }

  if (!base) {
    return res.status(200).json({ ok: true, alive: false, emails: [], phones: [] });
  }

  const subUrls = new Set(paths.slice(1).map((p) => `${base}${p}`));
  for (const m of home.matchAll(/href=["']([^"'#]+)["']/gi)) {
    const raw = decEntities(m[1]).trim();
    if (!raw || /^(mailto:|tel:|javascript:)/i.test(raw)) continue;
    try {
      const u = new URL(raw, base);
      if (u.hostname.replace(/^www\./i, "").toLowerCase() === domain && subUrls.size < 25) {
        subUrls.add(`${u.origin}${u.pathname}`);
      }
    } catch {}
  }

  (await Promise.all([...subUrls].map(getHtml))).forEach(parseHtml);
  return res.status(200).json({ ok: true, alive: true, emails: [...emails], phones: [...phones] });
}
