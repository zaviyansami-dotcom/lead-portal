export default async function handler(req, res) {
  const { domain } = req.query;
  if (!domain) return res.status(400).json({ alive: false });

  const ping = async (url) => {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), 5000);
    try {
      const r = await fetch(url, { method: 'HEAD', signal: c.signal, headers: { 'User-Agent': 'Mozilla/5.0' } });
      return r.status < 500;
    } catch {
      return false;
    } finally {
      clearTimeout(t);
    }
  };

  const alive = (await ping(`https://${domain}`)) || (await ping(`http://${domain}`));
  return res.status(200).json({ alive });
}
