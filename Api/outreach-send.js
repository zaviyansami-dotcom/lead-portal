import nodemailer from "nodemailer";
import { createClient } from "@supabase/supabase-js";

const sb = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

export default async function handler(req, res) {
  const auth = req.headers.authorization || "";
  const secret = process.env.CRON_SECRET;
  const isVercelCron = Boolean(req.headers["x-vercel-cron"]);
  if (secret && !isVercelCron && auth !== `Bearer ${secret}`) {
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }

  try {
    const nowIso = new Date().toISOString();
    const { data: due, error } = await sb
      .from("outreach_queue")
      .select("*")
      .eq("status", "pending")
      .lte("scheduled_at", nowIso)
      .order("scheduled_at", { ascending: true })
      .limit(3);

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
          .update({ status: "pending", error_msg: "Sender inactive or missing app_password" })
          .eq("id", claimed.id);
        continue;
      }

      try {
        const transporter = nodemailer.createTransport({
          service: "gmail",
          auth: { user: sender.email, pass: sender.app_password }
        });

        await transporter.sendMail({
          from: sender.sender_name ? `"${sender.sender_name}" <${sender.email}>` : sender.email,
          to: claimed.recipient_email,
          subject: claimed.subject,
          text: claimed.body
        });

        await sb
          .from("outreach_queue")
          .update({ status: "sent", sent_at: new Date().toISOString(), error_msg: null })
          .eq("id", claimed.id);
        sent++;
      } catch (err) {
        await sb
          .from("outreach_queue")
          .update({ status: "pending", error_msg: String(err?.message || err) })
          .eq("id", claimed.id);
      }
    }

    return res.status(200).json({ ok: true, sent });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
}
