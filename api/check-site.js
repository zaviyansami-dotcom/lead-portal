export default async function handler(req, res) {
  const domain = String(req.query?.domain || "")
    .trim()
    .toLowerCase()
    .replace(/^(https?:\/\/)+/i, "")
    .replace(/^www\./i, "")
    .split(/[\/?#\s]/)[0]
    .replace(/\.+$/, "");

  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
    return res.status(400).json({ ok: false, alive: false, error: "Invalid domain" });
  }

  const ping = async (url, method = "HEAD") => {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), 5000);
    try {
      const r = await fetch(url, {
        method,
        redirect: "follow",
        signal: c.signal,
        headers: { "User-Agent": "Mozilla/5.0" }
      });
      return r.status < 500;
    } catch {
      return false;
    } finally {
      clearTimeout(t);
    }
  };

  const alive =
    (await ping(`https://${domain}`, "HEAD")) ||
    (await ping(`https://${domain}`, "GET")) ||
    (await ping(`http://${domain}`, "HEAD")) ||
    (await ping(`http://${domain}`, "GET"));

  return res.status(200).json({ ok: true, alive });
}
