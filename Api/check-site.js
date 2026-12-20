export default async function handler(req, res) {
  const domain = String(req.query?.domain || "").trim();
  if (!domain) return res.status(400).json({ ok: false, alive: false });
  try {
    const r = await fetch(`https://${domain}`, {
      method: "HEAD",
      signal: AbortSignal.timeout(4000)
    });
    return res.status(200).json({ ok: true, alive: r.ok || r.status < 500 });
  } catch {
    return res.status(200).json({ ok: true, alive: false });
  }
}
