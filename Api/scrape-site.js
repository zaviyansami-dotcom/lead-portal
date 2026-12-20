export default async function handler(req, res) {
  const domain = String(req.query?.domain || "").trim();
  if (!domain) return res.status(400).json({ ok: false, emails: [], phones: [] });
  try {
    const html = await fetch(`https://${domain}`, {
      signal: AbortSignal.timeout(5000)
    }).then((r) => r.text());
    const emails = [
      ...new Set(html.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [])
    ];
    return res.status(200).json({ ok: true, emails, phones: [] });
  } catch {
    return res.status(200).json({ ok: false, emails: [], phones: [] });
  }
}
