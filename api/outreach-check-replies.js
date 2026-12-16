import { createClient } from "@supabase/supabase-js";
import { ImapFlow } from "imapflow";

const SB_URL = process.env.SUPABASE_URL || "https://fziiiorjyrekfvlwwntr.supabase.co";
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || "sb_publishable_IJ-wcgEm6y7Fp5l04yu5Ow_V7xK6Y5P";
const sb = createClient(SB_URL, SB_KEY);

const cleanDom = (s) =>
  String(s || "")
    .trim()
    .toLowerCase()
    .replace(/^(https?:\/\/)+/i, "")
    .replace(/^www\./i, "")
    .split(/[\/?#\s]/)[0];

function getDailyCap(warmupStart, todayStr) {
  const baseStr = warmupStart || todayStr;
  const baseMs = new Date(`${baseStr}T00:00:00Z`).getTime();
  const nowMs = new Date(`${todayStr}T00:00:00Z`).getTime();
  const days = Math.max(1, Math.floor((nowMs - baseMs) / 86400000) + 1);
  if (days <= 7) return 15;
  if (days <= 14) return 30;
  if (days <= 21) return 50;
  if (days <= 28) return 75;
  return 85;
}

function isAutoOrBounce({ fromAddr, subject, headersRaw, textSnippet }) {
  const from = String(fromAddr || "").toLowerCase();
  const sub = String(subject || "").toLowerCase();
  const hdr = String(headersRaw || "").toLowerCase();
  const txt = String(textSnippet || "").toLowerCase();

  const isBounce =
    /mailer-daemon|postmaster|mail delivery subsystem|delivery status/i.test(from) ||
    /delivery status notification|undeliverable|address not found|mail delivery failed|returned mail|550 5\.1\.1/i.test(sub + " " + txt);

  if (isBounce) return { type: "bounce" };

  const isAuto =
    /auto-submitted:\s*(auto-replied|auto-generated|auto-notified)/i.test(hdr) ||
    /x-autoreply:|x-auto-response-suppress:|precedence:\s*(bulk|junk|auto_reply)/i.test(hdr) ||
    /out of office|automatic reply|auto-reply|autoreply|on vacation|away from (my )?desk|ooo:/i.test(sub);

  if (isAuto) return { type: "auto" };
  return { type: "human" };
}

export default async function handler(req, res) {
  try {
    const reqSender = String(req.body?.sender_email || req.query?.sender_email || "").trim().toLowerCase();

    let senderQuery = sb.from("outreach_senders").select("*").eq("active", true);
    if (reqSender) senderQuery = senderQuery.eq("email", reqSender);
    const { data: senders } = await senderQuery;

    const { data: allSenders } = await sb.from("outreach_senders").select("*").eq("active", true);
    const { data: queueRows } = await sb.from("outreach_queue").select("*").order("created_at", { ascending: false });

    const queue = queueRows || [];
    const sentByRecipient = new Map();
    const sentByDomain = new Map();

    for (const r of queue) {
      if (r.status === "sent" || r.status === "pending") {
        const rec = String(r.recipient_email || "").toLowerCase();
        const dom = cleanDom(r.domain);
        if (rec) sentByRecipient.set(rec, r);
        if (dom) {
          if (!sentByDomain.has(dom)) sentByDomain.set(dom, []);
          sentByDomain.get(dom).push(r);
        }
      }
    }

    let repliesFound = 0;
    let bouncesFound = 0;
    let autoRepliesIgnored = 0;

    const sinceDate = new Date(Date.now() - 14 * 86400000);

    for (const s of senders || []) {
      const client = new ImapFlow({
        host: "imap.gmail.com",
        port: 993,
        secure: true,
        auth: {
          user: s.email,
          pass: String(s.app_password || "").replace(/\s+/g, "")
        },
        logger: false
      });

      try {
        await client.connect();
        const lock = await client.getMailboxLock("INBOX");
        try {
          const uids = await client.search({ since: sinceDate });
          for (const uid of uids.slice(-150)) {
            const msg = await client.fetchOne(uid, { envelope: true, source: true });
            const fromAddr = String(msg?.envelope?.from?.[0]?.address || "").toLowerCase();
            if (!fromAddr || fromAddr === s.email.toLowerCase()) continue;

            const subject = msg?.envelope?.subject || "";
            const rawStr = msg?.source ? msg.source.toString("utf8").slice(0, 6000) : "";
            const [headersPart, bodyPart = ""] = rawStr.split(/\r?\n\r?\n/);

            const classification = isAutoOrBounce({
              fromAddr,
              subject,
              headersRaw: headersPart,
              textSnippet: bodyPart.slice(0, 1200)
            });

            if (classification.type === "bounce") {
              const bouncedMatch = bodyPart.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [];
              for (const cand of bouncedMatch) {
                const row = sentByRecipient.get(cand.toLowerCase());
                if (row && row.status !== "bounced") {
                  await sb.from("outreach_queue").update({ status: "bounced", error_msg: "Bounced email" }).eq("id", row.id);
                  row.status = "bounced";
                  bouncesFound++;
                }
              }
              continue;
            }

            const fromDom = cleanDom(fromAddr.split("@")[1] || "");
            const matchedRow = sentByRecipient.get(fromAddr) || (sentByDomain.get(fromDom) || [])[0];
            if (!matchedRow) continue;

            if (classification.type === "auto") {
              autoRepliesIgnored++;
              await sb
                .from("outreach_queue")
                .update({ error_msg: "Auto-reply / Out-of-Office ignored" })
                .eq("id", matchedRow.id);
              continue;
            }

            // Genuine Human Reply
            if (matchedRow.status !== "replied") {
              await sb
                .from("outreach_queue")
                .update({
                  status: "replied",
                  replied_at: new Date().toISOString(),
                  error_msg: null
                })
                .eq("id", matchedRow.id);
              matchedRow.status = "replied";
              repliesFound++;

              // Cancel any pending 10-day reminders for this domain
              await sb
                .from("outreach_queue")
                .update({ status: "locked", error_msg: "Cancelled: human reply received on domain" })
                .ilike("domain", fromDom)
                .eq("status", "pending")
                .eq("is_reminder", true);
            }
          }
        } finally {
          lock.release();
        }
        await client.logout();
      } catch {
        try { await client.logout(); } catch {}
      }
    }

    // 10-Day Auto-Reminder Queueing (Reminders take priority in today's daily cap)
    const now = new Date();
    const todayStr = now.toISOString().slice(0, 10);
    const tenDaysMs = 10 * 86400000;

    const humanRepliedDomains = new Set(
      queue
        .filter(
          (r) =>
            r.status === "replied" &&
            !/auto-reply|autoreply|out of office|vacation|automatic reply/i.test(r.error_msg || "")
        )
        .map((r) => cleanDom(r.domain))
    );

    const alreadyReminded = new Set(
      queue
        .filter((r) => r.is_reminder && (r.status === "sent" || r.status === "pending"))
        .map((r) => String(r.recipient_email || "").toLowerCase())
    );

    const remainingCapBySender = new Map();
    for (const s of allSenders || []) {
      const cap = getDailyCap(s.warmup_start, todayStr);
      const usedToday = queue.filter(
        (r) =>
          String(r.sender_email || "").toLowerCase() === s.email.toLowerCase() &&
          (r.status === "sent" || r.status === "pending") &&
          String(r.scheduled_at || r.sent_at || "").startsWith(todayStr)
      ).length;
      remainingCapBySender.set(s.email.toLowerCase(), Math.max(0, cap - usedToday));
    }

    // Group eligible 10-day silent emails by domain so entire domain goes same day on original sender
    const dueByDomain = new Map();
    for (const r of queue) {
      if (r.status !== "sent" || r.is_reminder) continue;
      const dom = cleanDom(r.domain);
      const rec = String(r.recipient_email || "").toLowerCase();
      if (!dom || !rec || humanRepliedDomains.has(dom) || alreadyReminded.has(rec)) continue;

      const sentMs = new Date(r.sent_at || r.created_at || 0).getTime();
      if (!sentMs || now.getTime() - sentMs < tenDaysMs) continue;

      if (!dueByDomain.has(dom)) {
        dueByDomain.set(dom, {
          domain: r.domain,
          sender_email: String(r.sender_email || "").toLowerCase(),
          items: []
        });
      }
      dueByDomain.get(dom).items.push(r);
    }

    let cursorMs = now.getTime() + 60000;
    const reminderInserts = [];

    for (const grp of dueByDomain.values()) {
      const avail = remainingCapBySender.get(grp.sender_email) || 0;
      // Domain overflow rule: if all domain reminders don't fit today, leave entire domain pending for tomorrow
      if (avail < grp.items.length) continue;

      remainingCapBySender.set(grp.sender_email, avail - grp.items.length);
      for (const orig of grp.items) {
        const baseSub = String(orig.subject || "").trim();
        const reSub = baseSub.toLowerCase().startsWith("re:") ? baseSub : `Re: ${baseSub}`;
        reminderInserts.push({
          sender_email: grp.sender_email,
          domain: orig.domain,
          recipient_email: orig.recipient_email,
          batch_label: "10-Day Auto Reminder",
          group_no: orig.group_no || 1,
          subject: reSub,
          body: `Hi there,\n\nJust following up on my earlier email regarding ${orig.domain}. Would you like me to share our updated high-DR/DA guest post list and pricing?\n\nBest regards,\nSami Kamal\nZ&U Link Building Agency`,
          is_reminder: true,
          scheduled_at: new Date(cursorMs).toISOString(),
          status: "pending"
        });
        cursorMs += 55000 + Math.floor(Math.random() * 10001);
      }
    }

    if (reminderInserts.length) {
      await sb.from("outreach_queue").insert(reminderInserts);
    }

    return res.status(200).json({
      ok: true,
      repliesFound,
      bouncesFound,
      autoRepliesIgnored,
      remindersScheduled: reminderInserts.length
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err?.message || "Reply check failed" });
  }
}
