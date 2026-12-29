import nodemailer from "nodemailer";
import { createClient } from "@supabase/supabase-js";
import { ImapFlow } from "imapflow";

const sb = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const QAMAR_SUBJECT_TEMPLATE = "Quick question about {{domain}}’s rankings";

const QAMAR_BODY_TEMPLATE = `Hi {{domain}} team,

I took a quick look at your site and noticed you’re competing in your category—where authority is still what decides who holds page one on Google.

We work directly with editors on vetted sites that publish guest posts and link insertions (real organic traffic, no PBNs, permanent placements). Most clients use them to lift commercial pages, build topical trust, and bring in referral traffic without waiting months on cold outreach. That way, you can grow organic traffic and sales without ongoing ad spend—just a one-time placement budget.

I also have current options tailored to your category in a Google Sheet, complete with DR, traffic, pricing, and turnaround times.

Would you like me to reply with the sheet link? Just reply "yes."

Best,
Sami Kamal`;

function extractDomain(row = {}) {
  const raw =
    row.domain ||
    row.website ||
    (row.recipient_email || "").split("@")[1] ||
    "your site";
  return String(raw)
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .split("/")[0];
}

function renderTemplate(text, domain) {
  return String(text || "")
    .replaceAll("{{domain}}", domain)
    .replaceAll("[Website Name]", domain)
    .replaceAll("{{first_name}}", `${domain} team`)
    .replaceAll("[First Name]", `${domain} team`);
}

function resolveEmailContent(row = {}) {
  const domain = extractDomain(row);
  const rawSubject = row.subject?.trim() || QAMAR_SUBJECT_TEMPLATE;
  const rawBody = row.body?.trim() || QAMAR_BODY_TEMPLATE;

  return {
    domain,
    subject: renderTemplate(rawSubject, domain),
    body: renderTemplate(rawBody, domain)
  };
}

/* ---- Reminder ko pehli email ki asli Gmail thread me bhejne ke liye ----
   Gmail SMTP Message-ID badal deta hai, isliye pehli email ka asli Message-ID
   sender ke "Sent Mail" se IMAP ke zariye nikalte hain. Fail ho to reminder
   bina thread-headers ke (pehle jaisa) chala jata hai. */
const normSubj = (s) => String(s || "").replace(/^\s*((re|fw|fwd)\s*:\s*)+/i, "").replace(/\s+/g, " ").trim().toLowerCase();

async function findOriginalThread(sender, claimed) {
  const { data: orig } = await sb
    .from("outreach_queue")
    .select("subject,sent_at")
    .eq("sender_email", claimed.sender_email)
    .eq("recipient_email", claimed.recipient_email)
    .eq("is_reminder", false)
    .eq("status", "sent")
    .order("sent_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!orig?.subject) return null;

  const client = new ImapFlow({
    host: "imap.gmail.com", port: 993, secure: true,
    auth: { user: sender.email, pass: sender.app_password }, logger: false,
  });
  const work = (async () => {
    await client.connect();
    const boxes = await client.list();
    const sentBox = boxes.find((b) => b.specialUse === "\\Sent")?.path || "[Gmail]/Sent Mail";
    const lock = await client.getMailboxLock(sentBox);
    try {
      const sentAt = orig.sent_at ? new Date(orig.sent_at) : new Date(Date.now() - 30 * 86400000);
      const since = new Date(sentAt.getTime() - 2 * 86400000);
      const uids = ((await client.search({ to: claimed.recipient_email, since }, { uid: true })) || []).slice(-12);
      if (!uids.length) return null;
      const want = normSubj(orig.subject);
      let best = null;
      for await (const m of client.fetch(uids, { uid: true, envelope: true, headers: ["references"] }, { uid: true })) {
        const env = m.envelope || {};
        if (!env.messageId || normSubj(env.subject) !== want) continue;
        const d = env.date ? new Date(env.date).getTime() : 0;
        if (!best || d < best.d) {
          const refs = m.headers ? m.headers.toString().replace(/^references:\s*/i, "").replace(/\s+/g, " ").trim() : "";
          best = { d, messageId: env.messageId, subject: env.subject, refs };
        }
      }
      if (!best) return null;
      return {
        inReplyTo: best.messageId,
        references: [best.refs, best.messageId].filter(Boolean).join(" ").trim(),
        subject: /^\s*re\s*:/i.test(best.subject) ? best.subject : `Re: ${best.subject}`,
      };
    } finally {
      lock.release();
    }
  })();
  const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error("thread lookup timeout")), 12000));
  try {
    return await Promise.race([work, timeout]);
  } finally {
    client.close();
  }
}

export const config = { maxDuration: 30 };

export default async function handler(req, res) {
  const auth = req.headers.authorization || "";
  const secret = process.env.CRON_SECRET;
  const isVercelCron = Boolean(req.headers["x-vercel-cron"]);
  const isSameOrigin = req.headers["sec-fetch-site"] === "same-origin";
  if (secret && !isVercelCron && !isSameOrigin && auth !== `Bearer ${secret}`) {
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }

  try {
    const nowIso = new Date().toISOString();

    // Recover rows stuck in "sending" (function killed earlier)
    const staleIso = new Date(Date.now() - 3 * 60 * 1000).toISOString();
    await sb
      .from("outreach_queue")
      .update({ status: "pending" })
      .eq("status", "sending")
      .lte("scheduled_at", staleIso);
    const { data: due, error } = await sb
      .from("outreach_queue")
      .select("*")
      .eq("status", "pending")
      .lte("scheduled_at", nowIso)
      .order("scheduled_at", { ascending: true })
      .limit(1);

    if (error) return res.status(500).json({ ok: false, error: error.message });
    if (!due?.length) return res.status(200).json({ ok: true, sent: 0 });

    let sent = 0;
    for (const row of due) {
      const { data: claimed } = await sb
        .from("outreach_queue")
        .update({ status: "sending" })
        .eq("id", row.id)
        .eq("status", "pending")
        .select()
        .maybeSingle();

      if (!claimed) continue;

      const { data: sender } = await sb
        .from("outreach_senders")
        .select("*")
        .eq("email", claimed.sender_email)
        .maybeSingle();

      if (!sender?.app_password || sender.active === false) {
        await sb
          .from("outreach_queue")
          .update({
            status: "pending",
            scheduled_at: new Date(Date.now() + 20 * 60 * 1000).toISOString(),
            error_msg: "Sender inactive or missing app_password"
          })
          .eq("id", claimed.id);
        continue;
      }

      const { subject, body } = resolveEmailContent(claimed);
      const senderName = sender.sender_name || claimed.sender_name || "Sami Kamal";

      let thread = null;
      if (claimed.is_reminder) {
        try { thread = await findOriginalThread(sender, claimed); } catch { thread = null; }
      }

      try {
        const transporter = nodemailer.createTransport({
          service: "gmail",
          auth: { user: sender.email, pass: sender.app_password },
          connectionTimeout: 10000,
          greetingTimeout: 10000,
          socketTimeout: 15000
        });

        await transporter.sendMail({
          from: senderName ? `"${senderName}" <${sender.email}>` : sender.email,
          to: claimed.recipient_email,
          subject: thread?.subject || subject,
          text: body,
          ...(thread ? { inReplyTo: thread.inReplyTo, references: thread.references } : {})
        });

        await sb
          .from("outreach_queue")
          .update({
            status: "sent",
            subject: thread?.subject || subject,
            body,
            sent_at: new Date().toISOString(),
            error_msg: null
          })
          .eq("id", claimed.id);
        sent++;
      } catch (err) {
        await sb
          .from("outreach_queue")
          .update({
            status: "pending",
            scheduled_at: new Date(Date.now() + 20 * 60 * 1000).toISOString(),
            error_msg: String(err?.message || err)
          })
          .eq("id", claimed.id);
      }
    }

    return res.status(200).json({ ok: true, sent });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
}
