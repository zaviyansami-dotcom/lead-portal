import { createClient } from "@supabase/supabase-js";
import nodemailer from "nodemailer";

const sb = createClient(
  process.env.SUPABASE_URL || "https://fziiiorjyrekfvlwwntr.supabase.co",
  process.env.SUPABASE_SERVICE_ROLE_KEY || "sb_publishable_IJ-wcgEm6y7Fp5l04yu5Ow_V7xK6Y5P"
);

function dailyCap(warmupStart) {
  const days = Math.floor((Date.now() - new Date(warmupStart).getTime()) / 86400000) + 1;
  if (days <= 7) return 50;
  if (days <= 14) return 100;
  if (days <= 21) return 200;
  return 400;
}

export default async function handler(req, res) {
  try {
    const nowIso = new Date().toISOString();
    const todayStart = new Date();
    todayStart.setUTCHours(0, 0, 0, 0);

    const { data: due, error } = await sb
      .from("outreach_queue")
      .select("*")
      .eq("status", "pending")
      .lte("scheduled_at", nowIso)
      .order("scheduled_at", { ascending: true })
      .limit(10);

    if (error) return res.status(500).json({ ok: false, error: error.message });
    if (!due?.length) return res.json({ ok: true, processed: 0 });

    const { data: senders } = await sb.from("outreach_senders").select("*");
    const { data: bl } = await sb.from("outreach_blacklist").select("domain");
    const blackSet = new Set((bl || []).map(x => x.domain.toLowerCase()));
    const senderMap = Object.fromEntries((senders || []).map(s => [s.email.toLowerCase(), s]));

    let sentCount = 0;

    for (const item of due) {
      const sKey = item.sender_email.toLowerCase();
      const sender = senderMap[sKey];

      if (!sender || !sender.active) {
        await sb.from("outreach_queue").update({ status: "failed", error_msg: "Sender inactive or missing" }).eq("id", item.id);
        continue;
      }

      if (blackSet.has(item.domain.toLowerCase())) {
        await sb.from("outreach_queue").update({ status: "locked", error_msg: "Domain is globally blacklisted" }).eq("id", item.id);
        continue;
      }

      const cap = dailyCap(sender.warmup_start);
      const { count: sentToday } = await sb
        .from("outreach_queue")
        .select("id", { count: "exact", head: true })
        .eq("sender_email", item.sender_email)
        .eq("status", "sent")
        .gte("sent_at", todayStart.toISOString());

      if ((sentToday || 0) >= cap) {
        const tomorrow = new Date(new Date(item.scheduled_at).getTime() + 86400000).toISOString();
        await sb.from("outreach_queue").update({ scheduled_at: tomorrow }).eq("id", item.id);
        continue;
      }

      if (item.is_reminder) {
        const { count: repCount } = await sb
          .from("outreach_queue")
          .select("id", { count: "exact", head: true })
          .eq("sender_email", item.sender_email)
          .eq("domain", item.domain)
          .eq("status", "replied");

        if ((repCount || 0) > 0) {
          await sb.from("outreach_queue").update({
            status: "locked",
            error_msg: "Reply already received on this domain. Send manually from Gmail if needed."
          }).eq("id", item.id);
          continue;
        }
      }

      try {
        const transporter = nodemailer.createTransport({
          service: "gmail",
          auth: { user: sender.email, pass: sender.app_password.replace(/\s+/g, "") }
        });

        const subj = item.subject.replace(/\{domain\}/gi, item.domain);
        const body = item.body.replace(/\{domain\}/gi, item.domain);

        await transporter.sendMail({
          from: sender.sender_name ? `"${sender.sender_name}" <${sender.email}>` : sender.email,
          to: item.recipient_email,
          subject: subj,
          text: body
        });

        await sb.from("outreach_queue").update({
          status: "sent",
          sent_at: new Date().toISOString(),
          error_msg: null
        }).eq("id", item.id);

        sentCount++;
      } catch (mailErr) {
        const msg = String(mailErr?.message || mailErr);
        const isBounce = /550|553|554|User unknown|No such user|Recipient address rejected|Invalid/i.test(msg);
        await sb.from("outreach_queue").update({
          status: isBounce ? "bounced" : "failed",
          error_msg: msg.slice(0, 250)
        }).eq("id", item.id);
      }
    }

    return res.json({ ok: true, processed: sentCount });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
}
