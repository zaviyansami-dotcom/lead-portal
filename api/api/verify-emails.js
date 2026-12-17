import dns from "dns/promises";

const BLOCKED_DOMAINS = new Set([
  "example.com", "example.org", "example.net",
  "mailinator.com", "tempmail.com", "10minutemail.com",
  "guerrillamail.com", "trashmail.com", "yopmail.com",
  "sentry.io", "wixpress.com", "sentry.wixpress.com", "sentry-next.wixpress.com",
  "domain.com", "yourdomain.com", "email.com", "company.com", "test.com", "localhost"
]);

const JUNK_PREFIXES = /^(noreply|no-reply|donotreply|do-not-reply|mailer-daemon|postmaster|bounce|bounces|autoresponder|daemon|example|test|user|username|email)@/i;
const JUNK_FILES = /\.(avif|png|jpe?g|gif|svg|webp|ico|bmp|tiff|css|js|woff2?|ttf|eot|map|mp4|pdf)$/i;

async function checkDomainMailActive(domain) {
  if (!domain) return false;
  if (
    BLOCKED_DOMAINS.has(domain) ||
    [...BLOCKED_DOMAINS].some((d) => domain.endsWith("." + d))
  ) {
    return false;
  }

  try {
    const mx = await dns.resolveMx(domain);
    if (Array.isArray(mx) && mx.length > 0) return true;
  } catch {}

  try {
    const a = await dns.resolve4(domain);
    return Array.isArray(a) && a.length > 0;
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const emails = Array.isArray(body.emails) ? body.emails : [];

    const cleanUnique = [
      ...new Set(
        emails
          .map((e) => String(e || "").trim().toLowerCase().replace(/\.+$/, ""))
          .filter((e) => {
            if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(e)) return false;
            if (JUNK_PREFIXES.test(e) || JUNK_FILES.test(e)) return false;
            const [local] = e.split("@");
            if (/^[0-9a-f]{24,64}$/i.test(local)) return false;
            return true;
          })
      )
    ];

    const domains = [...new Set(cleanUnique.map((e) => e.split("@")[1]))];
    const domainStatus = new Map();

    for (let i = 0; i < domains.length; i += 25) {
      const batch = domains.slice(i, i + 25);
      await Promise.all(
        batch.map(async (d) => {
          domainStatus.set(d, await checkDomainMailActive(d));
        })
      );
    }

    const activeEmails = cleanUnique.filter((e) => domainStatus.get(e.split("@")[1]));

    return res.status(200).json({
      ok: true,
      uniqueCount: cleanUnique.length,
      activeCount: activeEmails.length,
      skippedCount: cleanUnique.length - activeEmails.length,
      activeEmails
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || "Verification failed" });
  }
}
