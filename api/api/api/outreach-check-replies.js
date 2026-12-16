export default async function handler(req, res) {
  const proto = req.headers["x-forwarded-proto"] || "https";
  const host = req.headers.host;
  const baseUrl = `${proto}://${host}`;

  try {
    const sendRes = await fetch(`${baseUrl}/api/outreach-send`).then((r) => r.json()).catch((e) => ({ ok: false, error: e.message }));
    const minute = new Date().getUTCMinutes();
    let replyRes = null;
    if (minute % 15 === 0) {
      replyRes = await fetch(`${baseUrl}/api/outreach-check-replies`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      }).then((r) => r.json()).catch((e) => ({ ok: false, error: e.message }));
    }
    return res.status(200).json({ ok: true, send: sendRes, replies: replyRes });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err?.message || "Cron error" });
  }
}
