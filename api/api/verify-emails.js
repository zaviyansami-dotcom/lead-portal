import dns from 'dns/promises';

const BLOCKED_DOMAINS = new Set([
  'example.com', 'example.org', 'example.net',
  'mailinator.com', 'tempmail.com', '10minutemail.com',
  'guerrillamail.com', 'trashmail.com', 'yopmail.com',
  'sentry.io', 'wixpress.com', 'sentry.wixpress.com', 'sentry-next.wixpress.com'
]);

const JUNK_PREFIXES = /^(noreply|no-reply|donotreply|do-not-reply|mailer-daemon|postmaster|bounce)@/i;

async function checkDomainMailActive(domain) {
  if (!domain || BLOCKED_DOMAINS.has(domain)) return false;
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
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const emails = Array.isArray(body.emails) ? body.emails : [];

    const cleanUnique = [
      ...new Set(
        emails
          .map((e) => String(e || '').trim().toLowerCase())
          .filter((e) => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(e) && !JUNK_PREFIXES.test(e))
      )
    ];

    const domains = [...new Set(cleanUnique.map((e) => e.split('@')[1]))];
    const domainStatus = new Map();

    for (let i = 0; i < domains.length; i += 25) {
      const batch = domains.slice(i, i + 25);
      await Promise.all(
        batch.map(async (d) => {
          domainStatus.set(d, await checkDomainMailActive(d));
        })
      );
    }

    const activeEmails = cleanUnique.filter((e) => domainStatus.get(e.split('@')[1]));

    return res.status(200).json({
      ok: true,
      uniqueCount: cleanUnique.length,
      activeCount: activeEmails.length,
      skippedCount: cleanUnique.length - activeEmails.length,
      activeEmails
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || 'Verification failed' });
  }
}
