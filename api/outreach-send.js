import { createClient } from "@supabase/supabase-js";
import nodemailer from "nodemailer";

const SB_URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "https://fziiiorjyrekfvlwwntr.supabase.co";
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "sb_publishable_IJ-wcgEm6y7Fp5l04yu5Ow_V7xK6Y5P";

export default async function handler(req, res) {
  try {
    const sb = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
    const nowIso = new Date().toISOString();

    const { data: dueRows, error: qErr } = await sb
      .from("outreach_queue")
      .select("*")
      .eq("status", "pending")
      .lte("scheduled_at", nowIso)
      .order("scheduled_at", { ascending: true })
      .limit(1);

    if (qErr) return res.status(500).json({ ok: false, error: qErr.message });
    if (!dueRows || !dueRows.length) return res.status(200).json({ ok: true, sent: 0, message: "No due emails" });

    const row = dueRows[0];
    const sKey = String(row.sender_email || "").toLowerCase();

    const { data: senders, error: sErr } = await sb
      .from("outreach_senders")
      .select("*")
      .ilike("email", sKey)
      .limit(1);

    if (sErr) return res.status(500).json({ ok: false, error: sErr.message });

    const sender = senders && senders[0];
    const pass = String(sender?.app_password || "").replace(/\s+/g, "");

    if (!sender || !pass) {
      await sb.from("outreach_queue").update({
        status: "bounced",
        error_msg: "Missing Gmail App Password in outreach_senders"
      }).eq("id", row.id);
      return res.status(200).json({ ok: true, sent: 0, bounced: 1 });
    }

    const transporter = nodemailer.createTransport({
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
      auth: { user: sender.email, pass }
    });

    const fromLabel = sender.sender_name ? `"${sender.sender_name}" <${sender.email}>` : sender.email;

    try {
      await transporter.sendMail({
        from: fromLabel,
        to: row.recipient_email,
        subject: row.subject,
        text: row.body
      });

      await sb.from("outreach_queue").update({
        status: "sent",
        sent_at: new Date().toISOString(),
        error_msg: null
      }).eq("id", row.id);

      return res.status(200).json({ ok: true, sent: 1, id: row.id });
    } catch (err) {
      const msg = String(err?.message || "SMTP Send Failed");
      const isBounce = /550|5\.1\.1|5\.4\.1|user unknown|mailbox not found|recipient address rejected|invalid/i.test(msg);

      // Temporary error par 2 minute aage push karein taake loop na fase
      const retryAt = new Date(Date.now() + 2 * 60 * 1000).toISOString();

      await sb.from("outreach_queue").update({
        status: isBounce ? "bounced" : "pending",
        scheduled_at: isBounce ? row.scheduled_at : retryAt,
        error_msg: msg.slice(0, 240)
      }).eq("id", row.id);

      return res.status(200).json({ ok: false, sent: 0, error: msg });
    }
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
}
