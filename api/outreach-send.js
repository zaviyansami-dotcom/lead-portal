import { createClient } from "@supabase/supabase-js";
import nodemailer from "nodemailer";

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

export default async function handler(req, res) {
  try {
    const now = new Date();
    const nowIso = now.toISOString();
    const todayStr = nowIso.slice(0, 10);

    // 1. Check global 55-second minimum gap between ANY two sent emails
    const { data: lastGlobalSent } = await sb
      .from("outreach_queue")
      .select("sent_at, sender_email")
      .eq("status", "sent")
      .not("sent_at", "is", null)
      .order("sent_at", { ascending: false })
      .limit(1);

    if (lastGlobalSent?.length && lastGlobalSent[0].sent_at) {
      const elapsedSec = (now.getTime() - new Date(lastGlobalSent[0].sent_at).getTime()) / 1000;
      if (elapsedSec < 55) {
        return res.status(200).json({
          ok: true,
          sent: 0,
          reason: `Cooling down (${Math.ceil(55 - elapsedSec)}s remaining for 55-65s gap)`
        });
      }
    }

    // 2. Load active Gmail senders & blacklist
    const [{ data: senders }, { data: blRows }] = await Promise.all([
      sb.from("outreach_senders").select("*").eq("active", true).order("created_at", { ascending: true }),
      sb.from("outreach_blacklist").select("domain")
    ]);

    if (!senders?.length) {
      return res.status(200).json({ ok: false, error: "No active Gmail senders configured." });
    }

    const blacklist = new Set((blRows || []).map((b) => cleanDom(b.domain)));
    const senderMap = new Map(senders.map((s) => [s.email.toLowerCase(), s]));

    // 3. Count today's sent emails per sender to enforce strict warm-up cap
    const { data: todaySentRows } = await sb
      .from("outreach_queue")
      .select("sender_email, sent_at")
      .eq("status", "sent")
      .gte("sent_at", `${todayStr}T00:00:00.000Z`);

    const sentCountBySender = new Map();
    const lastSentBySender = new Map();
    for (const r of todaySentRows || []) {
      const em = String(r.sender_email || "").toLowerCase();
      sentCountBySender.set(em, (sentCountBySender.get(em) || 0) + 1);
      const t = new Date(r.sent_at || 0).getTime();
      if (t > (lastSentBySender.get(em) || 0)) lastSentBySender.set(em, t);
    }

    // 4. Fetch due pending items (Reminders prioritized first, then oldest scheduled_at)
    const { data: dueItems, error: qErr } = await sb
      .from("outreach_queue")
      .select("*")
      .eq("status", "pending")
      .lte("scheduled_at", nowIso)
      .order("is_reminder", { ascending: false })
      .order("scheduled_at", { ascending: true })
      .limit(40);

    if (qErr) return res.status(500).json({ ok: false, error: qErr.message });
    if (!dueItems?.length) return res.status(200).json({ ok: true, sent: 0, reason: "No due emails." });

    // Pick eligible item whose sender has cap remaining AND hasn't sent in last ~3 mins (when multiple senders exist)
    const lastSenderUsed = String(lastGlobalSent?.[0]?.sender_email || "").toLowerCase();
    const minPerSenderGapMs = senders.length >= 4 ? 175000 : (senders.length - 1) * 55000;

    let chosen = null;
    for (const item of dueItems) {
      const sEm = String(item.sender_email || "").toLowerCase();
      const sObj = senderMap.get(sEm);
      if (!sObj) continue;

      if (blacklist.has(cleanDom(item.domain))) {
        await sb.from("outreach_queue").update({ status: "locked", error_msg: "Blacklisted domain" }).eq("id", item.id);
        continue;
      }

      const cap = getDailyCap(sObj.warmup_start, todayStr);
      const used = sentCountBySender.get(sEm) || 0;
      if (used >= cap) continue;

      // Enforce round-robin turn (do not repeat same sender back-to-back if other senders exist)
      if (senders.length > 1 && sEm === lastSenderUsed) continue;
      const sinceLastThisSender = now.getTime() - (lastSentBySender.get(sEm) || 0);
      if (sinceLastThisSender < minPerSenderGapMs) continue;

      chosen = { item, sObj };
      break;
    }

    if (!chosen) {
      return res.status(200).json({
        ok: true,
        sent: 0,
        reason: "Waiting for sender rotation window or daily cap reached."
      });
    }

    const { item, sObj } = chosen;

    // 5. If this is a 10-day reminder, verify NO human reply on this domain & fetch original Message-ID
    let threadHeaders = {};
    let finalSubject = item.subject;

    if (item.is_reminder) {
      const { data: domHistory } = await sb
        .from("outreach_queue")
        .select("id, status, message_id, subject, error_msg, is_reminder")
        .ilike("domain", cleanDom(item.domain));

      const hasHumanReply = (domHistory || []).some(
        (h) =>
          h.status === "replied" &&
          !/auto-reply|autoreply|out of office|vacation|automatic reply|mailer-daemon/i.test(h.error_msg || "")
      );

      if (hasHumanReply) {
        await sb
          .from("outreach_queue")
          .update({ status: "locked", error_msg: "Skipped reminder: human reply already received on domain" })
          .eq("id", item.id);
        return res.status(200).json({ ok: true, sent: 0, reason: "Skipped reminder due to domain human reply." });
      }

      const origRow = (domHistory || []).find((h) => !h.is_reminder && h.status === "sent" && h.message_id);
      if (origRow?.message_id) {
        threadHeaders = {
          "In-Reply-To": origRow.message_id,
          References: origRow.message_id
        };
        const baseSub = String(origRow.subject || item.subject || "").trim();
        finalSubject = baseSub.toLowerCase().startsWith("re:") ? baseSub : `Re: ${baseSub}`;
      }
    }

    // 6. Send via Gmail SMTP (Nodemailer)
    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: sObj.email,
        pass: String(sObj.app_password || "").replace(/\s+/g, "")
      }
    });

    const fromDisplay = sObj.sender_name ? `"${sObj.sender_name}" <${sObj.email}>` : sObj.email;
    const info = await transporter.sendMail({
      from: fromDisplay,
      to: item.recipient_email,
      subject: finalSubject,
      text: item.body,
      headers: threadHeaders
    });

    const sentAt = new Date().toISOString();
    await sb
      .from("outreach_queue")
      .update({
        status: "sent",
        sent_at: sentAt,
        message_id: info.messageId || null,
        subject: finalSubject,
        error_msg: null
      })
      .eq("id", item.id);

    return res.status(200).json({
      ok: true,
      sent: 1,
      sender: sObj.email,
      recipient: item.recipient_email,
      domain: item.domain,
      is_reminder: Boolean(item.is_reminder),
      message_id: info.messageId || null
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err?.message || "Send failed" });
  }
}
