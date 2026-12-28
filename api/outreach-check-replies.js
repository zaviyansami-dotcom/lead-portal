import { createClient } from "@supabase/supabase-js";
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";

export const config = { maxDuration: 30 };

const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const BOUNCE_FROM = /mailer-daemon|postmaster/i;
const BOUNCE_SUBJ = /delivery status notification|undeliverable|delivery (has )?failed|delivery failure|returned mail|mail delivery (failed|subsystem)|message not delivered|couldn.?t be delivered|wasn.?t delivered/i;
const PERMANENT = /(^|\D)5\.1\.[0-9](\D|$)|5\.4\.1|address not found|couldn.?t be found|user unknown|unknown user|no such user|does not exist|doesn.?t exist|recipient (address )?rejected|invalid (recipient|address)|domain (name )?not found|unable to receive mail|mailbox (not found|unavailable)|nxdomain/i;
const SOFT = /mailbox full|over quota|quota exceeded|out of storage/i;
const AUTO_SUBJ = /automatic reply|auto.?reply|autoreply|out of (the )?office|vacation|away from (the )?office|on leave|do not reply|undeliverable|\bticket\b|case\s*#?\s*\d+|request (received|logged)|we.?ve received your|received your (message|e-?mail|request|enquiry|inquiry)|thanks? for contacting/i;
const AUTO_LOCAL = /no.?reply|do.?not.?reply|donotreply|mailer-daemon|postmaster|auto.?reply|auto.?respond|bounce/i;
const AUTO_BODY = /this is an automated|automated (message|response|reply)|auto-?generated|automatically generated|do not reply to this (e-?mail|message)|this is an automatic|i am (currently )?(out of (the )?office|away)|auto-?responder|this inbox is (monitored|not monitored)|this (mailbox|inbox|address) is not monitored|within \d+ (working|business) days|awaiting a reply|marked as awaiting|ticket (id|number|#)|case (id|number|#)|reference (id|number|#)|has been (received|logged|created)|we have received your (message|e-?mail|request|enquiry|inquiry)|monitored for (media|press)|(will|we.?ll) (get back|respond|be back) to you (within|as soon)/i;
const AUTO_HDR = [/^auto-submitted:\s*(?!no\b)\S+/im, /^x-autoreply:/im, /^x-autorespond:/im, /^precedence:\s*(auto_reply|junk)/im];
const EMAIL_RE = /[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}/gi;

function decodeQP(s) {
  return s.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

export function mimeText(raw, depth = 0) {
  const m = raw.match(/\r?\n\r?\n/);
  if (!m) return raw;
  const head = raw.slice(0, m.index);
  const body = raw.slice(m.index + m[0].length);
  const boundary = /boundary="?([^"\r\n;]+)"?/i.exec(head)?.[1];
  if (boundary && depth < 5) {
    return body.split("--" + boundary).map((p) => mimeText(p.replace(/^\r?\n/, ""), depth + 1)).join("\n");
  }
  const enc = (/content-transfer-encoding:\s*(\S+)/i.exec(head)?.[1] || "").toLowerCase();
  if (enc === "base64") return Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
  if (enc === "quoted-printable") return decodeQP(body);
  return body;
}

// Pure decision helper (also used by tests).
export function analyzeBounce(rawSource, knownRecipients) {
  const raw = String(rawSource || "");
  const text = mimeText(raw) + "\n" + decodeQP(raw);
  const permanent = PERMANENT.test(text) && !SOFT.test(text);
  if (!permanent) return { permanent: false, failed: [] };
  const found = new Set((text.match(EMAIL_RE) || []).map((e) => e.toLowerCase()));
  const failed = [...found].filter((e) => knownRecipients.has(e));
  return { permanent: true, failed };
}

export function classifyMessage({ from, subject, autoHeader }) {
  const isBounce = BOUNCE_FROM.test(from || "") || BOUNCE_SUBJ.test(subject || "");
  const local = String(from || "").split("@")[0];
  const isAuto =
    AUTO_SUBJ.test(subject || "") ||
    AUTO_LOCAL.test(local) ||
    AUTO_HDR.some((re) => re.test(autoHeader || ""));
  return { isBounce, isAuto };
}

export function bodyLooksAutomated(rawSource) {
  const text = mimeText(String(rawSource || "")).slice(0, 8000);
  return AUTO_BODY.test(text);
}

/* ===================== understanding a human reply ===================== */
function stripHtml(h) {
  return String(h || "").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>|<\/p>|<\/div>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
}

// Returns the text/plain part (falls back to stripped html).
export function plainText(raw, depth = 0) {
  const m = String(raw || "").match(/\r?\n\r?\n/);
  if (!m) return String(raw || "");
  const head = raw.slice(0, m.index);
  const body = raw.slice(m.index + m[0].length);
  const ctype = (/content-type:\s*([^;\r\n]+)/i.exec(head)?.[1] || "text/plain").trim().toLowerCase();
  const boundary = /boundary="?([^"\r\n;]+)"?/i.exec(head)?.[1];
  if (boundary && depth < 5) {
    const parts = body.split("--" + boundary).map((p) => p.replace(/^\r?\n/, "")).filter((p) => /\r?\n\r?\n/.test(p));
    let html = "";
    for (const p of parts) {
      const t = plainText(p, depth + 1);
      const pc = (/content-type:\s*([^;\r\n]+)/i.exec(p.split(/\r?\n\r?\n/)[0])?.[1] || "").toLowerCase();
      if (pc.includes("text/plain") && t.trim()) return t;
      if (pc.includes("multipart") && t.trim()) return t;
      if (pc.includes("text/html")) html = t;
    }
    return html;
  }
  const enc = (/content-transfer-encoding:\s*(\S+)/i.exec(head)?.[1] || "").toLowerCase();
  let txt = body;
  if (enc === "base64") txt = Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
  else if (enc === "quoted-printable") txt = decodeQP(body);
  if (ctype.includes("text/html")) return stripHtml(txt);
  if (ctype.startsWith("text/") || !ctype.includes("/")) return txt;
  return "";
}

// Only what the person newly wrote (quoted history removed).
export function newReplyText(text) {
  let t = String(text || "").replace(/\r/g, "");
  const cuts = [/^\s*On .{5,250}wrote:\s*$/im, /^\s*-{2,}\s*Original Message\s*-{2,}/im, /^\s*From:\s.+$/im, /^\s*>/m, /^_{5,}/m];
  let end = t.length;
  for (const re of cuts) { const i = t.search(re); if (i >= 0 && i < end) end = i; }
  return t.slice(0, end).replace(/\s+/g, " ").trim().slice(0, 600);
}

// "Thank you for contacting us, response time 1-2 days ..." = a robot, not a human
const AUTO_TEXT = /(response|reply|turnaround) time|may take \d|within \d+(\s*[-\u2013]\s*\d+)? (business |working )?(days?|hours?)|busier than usual|as quickly as possible|(will|we'll|we will|shall) (get back|respond|reply|be in touch|contact you)|(has|have) been (received|logged|forwarded|created)|we (have )?received your|your (message|e-?mail|enquiry|inquiry|request) (has|was)|(ticket|case|reference) ?(id|number|no|#)|automated|auto-?(reply|response|generated)|do not reply|this (mailbox|inbox|address) is (not )?monitored|(our|the) (support|customer (service|care)|sales) team will|out of (the )?office/i;
export const looksAutoText = (t) => AUTO_TEXT.test(String(t || ""));

const STOP_RE = /\b(unsubscribe|remove me|take me off|stop (emailing|sending|contacting|messaging)|do not (email|contact|message)|don'?t (email|contact|message)|not interested|no thanks|no thank you|opt.?out|leave me alone|report(ing)? (you )?(as )?spam)\b/i;
const YES_RE = /\b(yes|yeah|yep|yup|sure|ok(ay)?|please send|send (it|me|that|the|over)|go ahead|share (it|the)|interested|sounds good|i'?d like|would like)\b/i;
const HOLD_RE = /\?|\b(not sure|unsure|maybe|price|prices|pricing|cost|rate|rates|how much|how many|what|which|why|who|when|where|call|phone|meeting|budget|contract)\b/i;

// -> "stop" | "yes" | "needs"
export function classifyReply(text) {
  const t = String(text || "").trim();
  if (!t) return "needs";
  if (AUTO_TEXT.test(t)) return "auto";
  const words = t.split(/\s+/).length;
  if (words <= 80 && STOP_RE.test(t)) return "stop";
  if (YES_RE.test(t) && !HOLD_RE.test(t) && words <= 60) return "yes";
  return "needs";
}

const cleanDom = (s) => String(s || "").trim().toLowerCase().replace(/^www\./, "");

export function sheetReplyText(link) {
  return `Hi,

Thanks for getting back to me! Here is the Google Sheet with our current guest post and link options. It lists DR, monthly traffic, price and delivery time for each site:

${link}

Tell me which sites you like and I'll share the next steps.

Best,
Sami Kamal
Z&U Link Building Agency`;
}

/**
 * Does the right thing for ONE human reply. Never throws.
 * mailer: async ({from,to,subject,text,inReplyTo,references}) => void
 */
export async function actOnReply({ sb, sender, rows, reply, mailer, sheetLink }) {
  const text = reply.text || "";
  let kind = reply.auto ? "auto" : classifyReply(text);
  if (kind === "auto") return { kind: "auto", sent: false }; // ignored completely, row stays as "sent"
  const upd = { status: "replied", replied_at: reply.date.toISOString() };
  const res = { kind, sent: false };

  if (kind === "auto") {
    upd.error_msg = "Auto-reply";
  } else if (kind === "stop") {
    const domain = cleanDom(reply.row.domain || (reply.row.recipient_email || "").split("@")[1]);
    upd.error_msg = "Unsubscribed (auto)";
    if (domain) {
      await sb.from("outreach_blacklist").upsert({ domain, reason: "Unsubscribed" }, { onConflict: "domain" });
      const { data: pend } = await sb.from("outreach_queue").select("id,domain").eq("status", "pending").limit(5000);
      const ids = (pend || []).filter((p) => cleanDom(p.domain) === domain).map((p) => p.id);
      if (ids.length) await sb.from("outreach_queue").update({ status: "bounced", error_msg: "Unsubscribed (skipped)" }).in("id", ids).eq("status", "pending");
    }
  } else if (kind === "yes") {
    if (!sheetLink) {
      upd.error_msg = "NEEDS REPLY: send sheet (SHEET_LINK not set)";
      res.kind = "needs";
    } else {
      try {
        const subj = String(reply.subject || "Guest post options").replace(/^(\s*(re|aw|sv|rv)\s*:\s*)+/i, "");
        await mailer({
          from: sender.sender_name ? `"${sender.sender_name}" <${sender.email}>` : sender.email,
          to: reply.replyTo || reply.from, subject: `Re: ${subj}`, text: sheetReplyText(sheetLink),
          inReplyTo: reply.messageId || undefined, references: reply.messageId || undefined,
        });
        upd.error_msg = "Sheet sent (auto)";
        res.sent = true;
      } catch (e) {
        upd.error_msg = `NEEDS REPLY: auto-send failed (${String(e?.message || e).slice(0, 80)})`;
        res.kind = "needs";
      }
    }
  } else {
    upd.error_msg = `NEEDS REPLY: ${text.slice(0, 140)}`;
  }

  for (const row of rows) {
    await sb.from("outreach_queue").update(upd).eq("id", row.id).eq("status", "sent");
  }
  return res;
}


async function scanInbox(sender, sentRows) {
  const recipients = new Map(); // email -> row
  const domains = new Map(); // domain -> row (earliest)
  for (const r of sentRows) {
    const e = String(r.recipient_email || "").trim().toLowerCase();
    if (!e) continue;
    if (!recipients.has(e)) recipients.set(e, r);
    const d = e.split("@")[1];
    if (d && !domains.has(d)) domains.set(d, r);
  }

  const client = new ImapFlow({
    host: "imap.gmail.com", port: 993, secure: true,
    auth: { user: sender.email, pass: sender.app_password }, logger: false,
  });
  const result = { replies: [], bounced: new Set(), scanned: 0 };
  await client.connect();
  const lock = await client.getMailboxLock("INBOX");
  try {
    const since = new Date(Date.now() - 21 * 86400000);
    const uids = (await client.search({ since }, { uid: true })) || [];
    const recent = uids.slice(-250);
    const metas = [];
    if (recent.length) {
      for await (const msg of client.fetch(recent, { uid: true, envelope: true, headers: ["auto-submitted", "x-autoreply", "x-autorespond", "precedence"] }, { uid: true })) {
        metas.push({
          uid: msg.uid,
          from: msg.envelope?.from?.[0]?.address?.toLowerCase() || "",
          subject: msg.envelope?.subject || "",
          date: msg.envelope?.date ? new Date(msg.envelope.date) : null,
          messageId: msg.envelope?.messageId || "",
          replyTo: msg.envelope?.replyTo?.[0]?.address?.toLowerCase() || "",
          autoHeader: msg.headers ? msg.headers.toString() : "",
        });
      }
    }
    result.scanned = metas.length;

    const bounceUids = [];
    const candidates = [];
    for (const m of metas) {
      const c = classifyMessage(m);
      if (c.isBounce) { bounceUids.push(m.uid); continue; }
      let row = recipients.get(m.from);
      if (!row && /^\s*(re|aw|sv|rv)\s*:/i.test(m.subject)) row = domains.get((m.from.split("@")[1] || ""));
      if (!row || !m.date) continue;
      if (row.sent_at && m.date < new Date(row.sent_at)) continue;
      if (c.isAuto) continue; // automatic replies are ignored completely
      candidates.push({ uid: m.uid, row, date: m.date, from: m.from, replyTo: m.replyTo, subject: m.subject, messageId: m.messageId });
    }

    for (const cand of candidates.slice(-40)) {
      const one = await client.fetchOne(cand.uid, { source: true }, { uid: true });
      const src = one?.source ? one.source.toString("utf8") : "";
      if (src && bodyLooksAutomated(src)) continue;
      const humanText = newReplyText(plainText(src));
      if (looksAutoText(humanText)) continue;
      result.replies.push({
        row: cand.row, auto: false, date: cand.date, from: cand.from, replyTo: cand.replyTo,
        subject: cand.subject, messageId: cand.messageId, text: humanText,
      });
    }

    for (const uid of bounceUids.slice(-60)) {
      const one = await client.fetchOne(uid, { source: true }, { uid: true });
      const verdict = analyzeBounce(one?.source ? one.source.toString("utf8") : "", new Set(recipients.keys()));
      if (verdict.permanent) verdict.failed.forEach((e) => result.bounced.add(e));
    }
  } finally {
    lock.release();
    await client.logout().catch(() => {});
  }
  return { ...result, recipients };
}

export default async function handler(req, res) {
  const auth = req.headers.authorization || "";
  const secret = process.env.CRON_SECRET;
  const isVercelCron = Boolean(req.headers["x-vercel-cron"]);
  const isSameOrigin = req.headers["sec-fetch-site"] === "same-origin";
  if (secret && !isVercelCron && !isSameOrigin && auth !== `Bearer ${secret}`) {
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }

  const out = { ok: true, repliesFound: 0, bouncesFound: 0, removedFromSites: 0, scanned: 0 };
  try {
    const wanted = String(req.body?.sender_email || "").trim().toLowerCase();
    let q = sb.from("outreach_senders").select("email,app_password,active,sender_name");
    if (wanted) q = q.eq("email", wanted);
    const { data: senders, error: sErr } = await q;
    if (sErr) throw sErr;
    let active = (senders || []).filter((s) => s.app_password && s.active !== false).sort((a, b) => a.email.localeCompare(b.email));
    // cron call without a named Gmail: check ONE Gmail per call, rotating every 10 min (keeps each call fast)
    if (!wanted && active.length > 1) active = [active[Math.floor(Date.now() / 600000) % active.length]];
    if (!active.length) return res.status(200).json({ ...out, warning: "Koi active Gmail sender nahi mila." });

    for (const sender of active) {
      const { data: sentRows, error: rErr } = await sb
        .from("outreach_queue")
        .select("id,domain,recipient_email,sender_email,status,sent_at,is_reminder,error_msg")
        .eq("sender_email", sender.email)
        .eq("status", "sent")
        .limit(5000);
      if (rErr) throw rErr;
      // rows the owner marked "Ignored" (auto-reply) are never re-marked as replied
      const scanRows = (sentRows || []).filter((r) => !/ignored/i.test(String(r.error_msg || "")));
      if (!scanRows.length) continue;

      let scan;
      try {
        scan = await scanInbox(sender, scanRows);
      } catch (e) {
        out.warning = `${sender.email}: Gmail IMAP login/check fail (${e?.message || e})`;
        continue;
      }
      out.scanned += scan.scanned;

      // Replies (understood and, where safe, answered)
      const doneIds = new Set();
      const needs = [];
      const sheetLink = process.env.SHEET_LINK || "";
      const mailer = async (m) => {
        const tr = nodemailer.createTransport({ service: "gmail", auth: { user: sender.email, pass: sender.app_password }, connectionTimeout: 8000, socketTimeout: 10000 });
        await tr.sendMail(m);
      };
      for (const r of scan.replies) {
        const sameRecipient = sentRows.filter((x) => x.recipient_email?.toLowerCase() === r.row.recipient_email?.toLowerCase() && !doneIds.has(x.id));
        if (!sameRecipient.length) continue;
        sameRecipient.forEach((x) => doneIds.add(x.id));
        const act = await actOnReply({ sb, sender, rows: sameRecipient, reply: r, mailer, sheetLink });
        if (act.kind === "auto") { sameRecipient.forEach((x) => doneIds.delete(x.id)); continue; }
        out.repliesFound++;
        if (act.sent) out.sheetsSent = (out.sheetsSent || 0) + 1;
        if (act.kind === "stop") out.unsubscribed = (out.unsubscribed || 0) + 1;
        if (act.kind === "needs") { out.needsReply = (out.needsReply || 0) + 1; needs.push(`${r.row.domain} (${r.from}): ${String(r.text || "").slice(0, 160)}`); }
      }
      if (needs.length) {
        try {
          await mailer({ from: sender.email, to: process.env.SUMMARY_EMAIL || sender.email, subject: `Outreach: ${needs.length} reply need your answer`, text: needs.join("\n\n") });
        } catch {}
      }

      // Bounces
      for (const email of scan.bounced) {
        const domain = email.split("@")[1] || "";
        const { error: bErr } = await sb.from("outreach_queue")
          .update({ status: "bounced", error_msg: "Address not found (auto-detected)" })
          .eq("sender_email", sender.email).eq("recipient_email", email).in("status", ["sent", "pending"]);
        const { data: pend } = await sb.from("outreach_queue").select("id,recipient_email").eq("status", "pending").limit(5000);
        const pendIds = (pend || []).filter((p) => String(p.recipient_email || "").toLowerCase() === email).map((p) => p.id);
        if (pendIds.length) await sb.from("outreach_queue").update({ status: "bounced", error_msg: "Address not found (skipped)" }).in("id", pendIds).eq("status", "pending");
        if (!bErr) out.bouncesFound++;

        await sb.from("bad_emails").upsert({ email, domain, reason: "Address not found" }, { onConflict: "email" });

        const { data: sites } = await sb.from("sites").select("id,emails").eq("domain", domain);
        for (const s of sites || []) {
          const list = String(s.emails || "").split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
          const rest = list.filter((x) => x.toLowerCase() !== email);
          if (rest.length !== list.length) {
            const { error } = await sb.from("sites").update({ emails: rest.join(", ") }).eq("id", s.id);
            if (!error) out.removedFromSites++;
          }
        }
      }
    }
    return res.status(200).json(out);
  } catch (e) {
    return res.status(200).json({ ...out, ok: false, error: String(e?.message || e) });
  }
}
