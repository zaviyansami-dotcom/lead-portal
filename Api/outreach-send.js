import nodemailer from "nodemailer";
import { createClient } from "@supabase/supabase-js";

const sb = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const SHEET_URL = process.env.GUEST_POST_SHEET_URL || "YOUR_GOOGLE_SHEET_LINK";
const AGENCY_NAME = process.env.AGENCY_NAME || "Z and U Link Building Agency";

function hashString(input = "") {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pick(list, seed, offset = 0) {
  return list[(seed + offset) % list.length];
}

function extractDomain(email = "", row = {}) {
  if (row.domain) return String(row.domain).trim();
  const part = String(email).split("@")[1] || "your site";
  return part.trim();
}

function buildGuestPostPitch(row) {
  const seed = hashString(`${row.id || ""}|${row.recipient_email || ""}|${row.sender_email || ""}`);
  const domain = extractDomain(row.recipient_email, row);
  const senderLabel = row.sender_name || "Sami";

  const subjects = [
    `10,000+ guest post sites for ${domain} — DA/DR & traffic sheet`,
    `Guest post options for ${domain} (filter by DA, DR & budget)`,
    `${domain} outreach: 10k+ sites list & placement benefits`,
    `Publishing & backlink options for ${domain} (10,000+ sites)`
  ];

  const greetings = [
    "Hi team,",
    "Hello there,",
    "Hi marketing team,",
    "Good day,"
  ];

  const openers = [
    `I'm ${senderLabel} from ${AGENCY_NAME}. We maintain a live list of 10,000+ websites where you can pick sites matching your exact DA, DR, traffic, and budget.`,
    `Quick note from ${senderLabel} at ${AGENCY_NAME} — we have 10,000+ publisher sites ready to filter by your preferred DA/DR, traffic levels, and pricing.`,
    `I'm reaching out from ${AGENCY_NAME}. Our inventory covers 10,000+ sites so you can choose placements strictly on your DA, DR, traffic, and budget terms.`
  ];

  const benefits = [
    "Why guest posts can help: targeted referral traffic from relevant readers, stronger search visibility, brand authority/mentions, and contextually relevant links.",
    "Key benefits for your team: bringing in qualified referral visitors, building brand trust through third-party mentions, and supporting organic rankings with niche-fit placements.",
    "What you gain: real referral clicks, wider brand awareness in adjacent audiences, and steady authority growth without guessing on placements."
  ];

  const sheetAsk = [
    `With your permission, here is our Google Sheet link to browse at your pace: ${SHEET_URL}`,
    `If you're open to it, feel free to check the options in our Google Sheet here: ${SHEET_URL}`,
    `Whenever convenient, you can review the sheet here (with your permission): ${SHEET_URL}`
  ];

  const closings = [
    `Just reply with the URLs that fit ${domain} and I'll share terms.\n\nBest,\n${senderLabel}`,
    `Let me know which rows catch your eye and I'll send availability.\n\nThanks,\n${senderLabel}`,
    `Happy to share pricing on any picks you shortlist for ${domain}.\n\nRegards,\n${senderLabel}`
  ];

  const subject = row.subject?.trim()
    ? row.subject.trim()
    : pick(subjects, seed, 1);

  const body = [
    pick(greetings, seed, 2),
    "",
    pick(openers, seed, 3),
    "",
    pick(benefits, seed, 5),
    "",
    pick(sheetAsk, seed, 7),
    "",
    pick(closings, seed, 11)
  ].join("\n");

  return { subject, body };
}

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

      const { subject, body } = buildGuestPostPitch({
        ...claimed,
        sender_name: sender.sender_name || claimed.sender_name
      });

      try {
        const transporter = nodemailer.createTransport({
          service: "gmail",
          auth: { user: sender.email, pass: sender.app_password }
        });

        await transporter.sendMail({
          from: sender.sender_name ? `"${sender.sender_name}" <${sender.email}>` : sender.email,
          to: claimed.recipient_email,
          subject,
          text: body
        });

        await sb
          .from("outreach_queue")
          .update({
            status: "sent",
            subject,
            body,
            sent_at: new Date().toISOString(),
            error_msg: null
          })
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
