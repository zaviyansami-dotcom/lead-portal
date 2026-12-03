export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  const rawDomain = String(req.query.domain || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0]
    .trim();

  if (!rawDomain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(rawDomain)) {
    return res.status(400).json({ ok: false, error: "Invalid domain" });
  }

  const pathsToTry = ["", "/contact", "/contact-us", "/about", "/about-us"];
  const emailsSet = new Set();
  const phonesSet = new Set();
  let reachedAnyPage = false;

  const headers = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9"
  };

  for (const path of pathsToTry) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);

    try {
      const targetUrl = `https://${rawDomain}${path}`;
      const response = await fetch(targetUrl, {
        method: "GET",
        headers,
        redirect: "follow",
        signal: controller.signal
      });

      clearTimeout(timer);
      if (!response.ok) continue;

      const contentType = response.headers.get("content-type") || "";
      if (!contentType.includes("text/html") && !contentType.includes("text/plain")) {
        continue;
      }

      const html = await response.text();
      if (!html || html.length < 50) continue;
      reachedAnyPage = true;

      // Extract mailto emails
      const mailtoMatches = html.match(/mailto:([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/gi) || [];
      for (const m of mailtoMatches) {
        const cleanEmail = m.replace(/^mailto:/i, "").split("?")[0].trim().toLowerCase();
        if (isValidBusinessEmail(cleanEmail)) emailsSet.add(cleanEmail);
      }

      // Extract plain emails from HTML
      const textOnly = html
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ");

      const emailMatches = textOnly.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
      for (const em of emailMatches) {
        const cleanEmail = em.trim().toLowerCase();
        if (isValidBusinessEmail(cleanEmail)) emailsSet.add(cleanEmail);
      }

      // Extract tel: links
      const telMatches = html.match(/tel:([+0-9().\-\s]{7,25})/gi) || [];
      for (const t of telMatches) {
        const cleanPhone = cleanPhoneCandidate(t.replace(/^tel:/i, ""));
        if (cleanPhone) phonesSet.add(cleanPhone);
      }

      // Extract phone numbers from visible text
      const phoneMatches = textOnly.match(/(?:\+?\d{1,3}[\s.-]?)?\(?\d{2,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,4}/g) || [];
      for (const ph of phoneMatches) {
        const cleanPhone = cleanPhoneCandidate(ph);
        if (cleanPhone) phonesSet.add(cleanPhone);
      }

      // Stop early once we have enough contacts
      if (emailsSet.size >= 5 && phonesSet.size >= 3) break;
    } catch (_) {
      clearTimeout(timer);
    }
  }

  return res.status(200).json({
    ok: true,
    alive: reachedAnyPage || emailsSet.size > 0 || phonesSet.size > 0,
    domain: rawDomain,
    emails: [...emailsSet].slice(0, 8),
    phones: [...phonesSet].slice(0, 5)
  });
}

function isValidBusinessEmail(email) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return false;
  const blockedExtensions = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".css", ".js", ".woff", ".woff2"];
  if (blockedExtensions.some((ext) => email.endsWith(ext))) return false;
  const blockedDomains = ["sentry.io", "wixpress.com", "example.com", "domain.com", "email.com"];
  const domainPart = email.split("@")[1] || "";
  if (blockedDomains.includes(domainPart)) return false;
  return true;
}

function cleanPhoneCandidate(raw) {
  const s = String(raw || "").trim();
  const hasPlus = s.startsWith("+");
  const digits = s.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return null;
  // Filter out common date/year/zip-like 8-digit numbers without plus or separators
  if (!hasPlus && !/[\s()\-]/.test(s) && digits.length === 8) return null;
  return hasPlus ? `+${digits}` : digits;
}
