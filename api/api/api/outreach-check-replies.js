import { createClient } from "@supabase/supabase-js";
import { ImapFlow } from "imapflow";

const sb = createClient(
  process.env.SUPABASE_URL || "https://fziiiorjyrekfvlwwntr.supabase.co",
  process.env.SUPABASE_SERVICE_ROLE_KEY || "sb_publishable_IJ-wcgEm6y7Fp5l04yu5Ow_V7xK6Y5P"
);

export default async function handler(req, res) {
  try {
    const { sender_email } = req.body || req.query || {};
    let q = sb.from("outreach_senders").select("*").eq("active", true);
    if (sender_email) q = q.eq("email", sender_email);
    const { data: senders } = await q;

    let repliesFound = 0;
    let bouncesFound = 0;

    for (const s of senders || []) {
      const client = new ImapFlow({
        host: "imap.gmail.com",
        port: 993,
        secure: true,
        auth: { user: s.email, pass: s.app_password.replace(/\s+/g, "") },
        logger: false
      });

      try {
        await client.connect();
        const lock = await client.getMailboxLock("INBOX");
        try {
          const since = new Date(Date.now() - 30 * 86400000);
          const uids = await client.search({ since });
          const recent = uids.slice(-250);

          for await (const msg of client.fetch(recent, { envelope: true, source: true })) {
            const fromAddr = (msg.envelope?.from?.[0]?.address || "").toLowerCase();
            const subj = String(msg.envelope?.subject || "");
            const raw = msg.source ? msg.source.toString("utf8") : "";

            if (fromAddr.includes("mailer-daemon") || /Delivery Status Notification|Undeliverable/i.test(subj)) {
              const bouncedMatch = raw.match(/Final-Recipient:\s*rfc822;\s*([^\s\r\n]+)/i)
                || raw.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g);
              const target = Array.isArray(bouncedMatch)
                ? bouncedMatch.find(e => !e.toLowerCase().includes(s.email.toLowerCase()) && !e.includes("mailer-daemon"))
                : bouncedMatch?.[1];
              if (target) {
                const { data: upd } = await sb
                  .from("outreach_queue")
                  .update({ status: "bounced", error_msg: "Bounced in Gmail inbox" })
                  .eq("sender_email", s.email)
                  .eq("recipient_email", target.toLowerCase())
                  .eq("status", "sent")
                  .select("id");
                if (upd?.length) bouncesFound += upd.length;
              }
              continue;
            }

            const dom = fromAddr.split("@")[1];
            if (!dom || (dom === "gmail.com" && !fromAddr)) continue;

            const { data: matched } = await sb
              .from("outreach_queue")
              .select("id, domain")
              .eq("sender_email", s.email)
              .eq("recipient_email", fromAddr)
              .in("status", ["sent", "pending"]);

            if (matched?.length) {
              await sb
                .from("outreach_queue")
                .update({ status: "replied", replied_at: new Date().toISOString() })
                .eq("sender_email", s.email)
                .eq("recipient_email", fromAddr);
              repliesFound += matched.length;
            }
          }
        } finally {
          lock.release();
        }
        await client.logout();
      } catch (_) {}
    }

    return res.json({ ok: true, repliesFound, bouncesFound });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
}
