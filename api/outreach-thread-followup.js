// api/outreach-thread-followup.js
//
// Jis banday ne pehle reply kiya, maine (Gmail me) usay jawab diya, aur us ne
// 10 din tak dobara reply NAHI kiya -> usi Gmail se, usi mail chain ke upar,
// meri last email ko dekhte hue ek polite follow-up bhej do.
//
// Modes:
//   POST {dry_run:true}        -> sirf list batata hai kis ko jayega (kuch send nahi hota)
//   POST {} / cron GET          -> due follow-ups send karta hai
//   POST {action:"list"}        -> ab tak bheje gaye thread follow-ups ki list
//   POST {sender_email:"..."}   -> sirf ek Gmail account
//
// Zaroori: Supabase me table `outreach_thread_followups` (SQL file ke sath di gayi hai)
// aur package.json me `nodemailer`.
// Optional env: ANTHROPIC_API_KEY (follow-up ko last email ke hisab se AI se likhwane ke liye),
//               ANTHROPIC_MODEL, SENDER_NAME, SENDER_COMPANY

import { createClient } from "@supabase/supabase-js";
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import { classifyMessage } from "./outreach-check-replies.js";

export const config = { maxDuration: 30 };

const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const WAIT_DAYS = 10; // meri last reply ke kitne din baad follow-up
const MAX_AGE_DAYS = 45; // is se purani threads ko follow-up nahi
const MAX_PER_RUN = 5; // ek run me zyada se zyada kitne send (Gmail safety + 30s limit)
const TIME_BUDGET_MS = 24000;
const SENDER_NAME = process.env.SENDER_NAME || "Sami Kamal";
const SENDER_COMPANY = process.env.SENDER_COMPANY || "Z&U Link Building Agency";

const FREE_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "outlook.com", "hotmail.com", "live.com",
  "msn.com", "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com", "gmx.com", "mail.com", "zoho.com",
]);
const AUTO_ROW = /auto-reply|autoreply|out of office|vacation|automatic reply|mailer-daemon|delivery status/i;
const DECLINED = /unsubscribe|not interested|no,? thanks|no thank you|remove me|take me off|stop (emailing|sending|contacting)|do not (contact|email)|don.?t (contact|email)|please (stop|remove)|not looking/i;

/* ---------------- helpers ---------------- */

const normSubject = (s) => String(s || "").replace(/^\s*((re|fwd?|aw|sv|rv)\s*:\s*)+/gi, "").trim().toLowerCase();
const domOf = (e) => String(e || "").toLowerCase().split("@")[1] || "";
const cDom = (d) => String(d || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");

function decodeQP(s) {
  const t = s.replace(/=\r?\n/g, "");
  const bytes = [];
  for (let i = 0; i < t.length; i++) {
    if (t[i] === "=" && /^[0-9A-F]{2}$/i.test(t.substr(i + 1, 2))) { bytes.push(parseInt(t.substr(i + 1, 2), 16)); i += 2; }
    else bytes.push(...Buffer.from(t[i], "utf8"));
  }
  return Buffer.from(bytes).toString("utf8");
}

function stripHtml(h) {
  return String(h || "")
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n");
}

// Raw RFC822 se readable plain text (text/plain ko tarjeeh, warna html strip)
export function plainText(raw) {
  const out = { plain: "", html: "" };
  const walk = (part, depth) => {
    const m = part.match(/\r?\n\r?\n/);
    if (!m) return;
    const head = part.slice(0, m.index);
    const body = part.slice(m.index + m[0].length);
    const ctype = (/content-type:\s*([^;\s]+)/i.exec(head)?.[1] || "text/plain").toLowerCase();
    const boundary = /boundary="?([^"\r\n;]+)"?/i.exec(head)?.[1];
    if (ctype.startsWith("multipart/") && boundary && depth < 6) {
      for (const p of body.split("--" + boundary)) {
        const t = p.replace(/^\r?\n/, "");
        if (t.trim() && !t.startsWith("--")) walk(t, depth + 1);
      }
      return;
    }
    if (/content-disposition:\s*attachment/i.test(head)) return;
    const enc = (/content-transfer-encoding:\s*(\S+)/i.exec(head)?.[1] || "").toLowerCase();
    let txt = body;
    if (enc === "base64") txt = Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
    else if (enc === "quoted-printable") txt = decodeQP(body);
    if (ctype === "text/plain") out.plain += txt + "\n";
    else if (ctype === "text/html") out.html += txt;
  };
  walk(String(raw || ""), 0);
  return (out.plain.trim() ? out.plain : stripHtml(out.html)).replace(/\r/g, "").trim();
}

// "On ... wrote:" ke neeche ka purana quoted hissa aur ">" lines hata do
export function stripQuoted(text) {
  const cut = String(text || "").split(/\n[ \t]*On\s[\s\S]{3,250}?wrote:/)[0];
  return cut.split("\n").filter((l) => !/^\s*>/.test(l)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function headerOf(raw, name) {
  const idx = raw.search(/\r?\n\r?\n/);
  const head = (idx > -1 ? raw.slice(0, idx) : raw).replace(/\r?\n[ \t]+/g, " ");
  return new RegExp("^" + name + ":\\s*(.*)$", "im").exec(head)?.[1]?.trim() || "";
}

function firstName(name) {
  const w = String(name || "").trim().split(/\s+/)[0] || "";
  return /^[A-Za-z\u00C0-\u024F'’-]{2,20}$/.test(w) ? w : "there";
}

function fmtDate(d) {
  return d.toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" })
    .replace(/, (\d{1,2}:\d{2})/, " at $1");
}

/* ---------------- follow-up text ---------------- */

function templateBody(lastText) {
  const t = lastText.toLowerCase();
  if (/rate|price|pricing|cost|\$|usd|budget/.test(t))
    return "I wanted to gently follow up on my last email in case it got buried. Did you get a chance to look at the rates I shared? If any of them look interesting, just tell me which sites you prefer and I will take care of the rest.";
  if (/list|sites|websites|traffic|\bda\b|\bdr\b|metrics|niche/.test(t))
    return "I wanted to gently follow up on my last email in case it got buried. If it is useful, I can send over the updated site list with traffic details so you can pick what suits you best.";
  if (/call|meeting|chat|discuss|schedule/.test(t))
    return "I wanted to gently follow up on my last email in case it got buried. If a quick chat suits you better, I am happy to work around your schedule.";
  return "I wanted to gently follow up on my last email in case it got buried. If it makes sense on your side, I would be glad to share anything else that helps you decide.";
}

async function aiBody(lastText, name) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return null;
  const ctrl = new AbortController();
  const tm = setTimeout(() => ctrl.abort(), 7000);
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: ctrl.signal,
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: process.env.ANTHROPIC_MODEL || "claude-haiku-5-5",
        max_tokens: 300,
        messages: [{
          role: "user",
          content:
            `Write the body of a short, warm follow-up email (3-4 sentences, plain text) from ${SENDER_NAME} of ${SENDER_COMPANY}. ` +
            `The recipient (${name}) replied earlier to our guest-post outreach, I answered, and they have been silent for ${WAIT_DAYS} days. ` +
            `Refer to something specific from MY LAST EMAIL below, politely ask if they would like me to send what I offered or have any thoughts, and make it easy to say no. ` +
            `Do not be pushy, no emojis, no fake urgency. Output ONLY the body: no greeting, no sign-off, no subject.\n\nMY LAST EMAIL:\n"""\n${lastText.slice(0, 1500)}\n"""`,
        }],
      }),
    });
    const j = await r.json();
    const t = String(j?.content?.[0]?.text || "").trim();
    if (!t || t.length > 900 || /^subject:/i.test(t)) return null;
    return t;
  } catch {
    return null;
  } finally {
    clearTimeout(tm);
  }
}

async function composeFollowup({ toName, lastMine, lastMineDate, senderEmail, useAI }) {
  const lastText = stripQuoted(plainText(lastMine));
  const name = firstName(toName);
  const core = (useAI && (await aiBody(lastText, name))) || templateBody(lastText);
  const reply =
    `Hi ${name},\n\n${core}\n\n` +
    `No pressure at all - if now is not the right time, just let me know and I will not bother you again.\n\n` +
    `Best regards,\n${SENDER_NAME}\n${SENDER_COMPANY}`;
  const quoted = lastText.slice(0, 1500).split("\n").map((l) => "> " + l).join("\n");
  return `${reply}\n\nOn ${fmtDate(lastMineDate)}, ${SENDER_NAME} <${senderEmail}> wrote:\n${quoted}`;
}

/* ---------------- per-sender scan ---------------- */

async function processSender(sender, ctx, opts) {
  const res = { scanned: 0, due: [], sent: 0, skipped: 0, errors: [] };
  const now = Date.now();
  const self = sender.email.toLowerCase();

  // 1) kin logon ne (insaan ne) reply kiya hai
  const { data: rows, error } = await sb
    .from("outreach_queue")
    .select("id,domain,recipient_email,subject,sent_at,replied_at,status,error_msg")
    .eq("sender_email", sender.email).eq("status", "replied").limit(3000);
  if (error) throw error;
  const human = (rows || []).filter((r) => !AUTO_ROW.test(String(r.error_msg || "")))
    .filter((r) => !r.replied_at || now - new Date(r.replied_at).getTime() < (MAX_AGE_DAYS + 15) * 86400000);
  if (!human.length) return res;

  const byEmail = new Map(), byDomain = new Map(), bySubject = new Map(), firstSent = new Map();
  for (const r of human) {
    const rec = String(r.recipient_email || "").trim().toLowerCase();
    const key = cDom(r.domain) || domOf(rec);
    if (!key) continue;
    if (rec) byEmail.set(rec, key);
    const rd = domOf(rec);
    if (rd && !FREE_DOMAINS.has(rd)) byDomain.set(rd, key);
    if (!FREE_DOMAINS.has(key)) byDomain.set(key, key);
    const ns = normSubject(r.subject);
    if (ns) bySubject.set(ns, key);
    const ms = r.sent_at ? new Date(r.sent_at).getTime() : 0;
    if (!firstSent.has(key) || ms < firstSent.get(key)) firstSent.set(key, ms);
  }
  const keyFor = (addrs, subject) => {
    for (const a of addrs) if (byEmail.has(a)) return byEmail.get(a);
    for (const a of addrs) { const d = domOf(a); if (d && !FREE_DOMAINS.has(d) && byDomain.has(d)) return byDomain.get(d); }
    const ns = normSubject(subject);
    return ns && bySubject.has(ns) ? bySubject.get(ns) : null;
  };

  // 2) pehle se bheje / skip hue
  const { data: done } = await sb.from("outreach_thread_followups").select("domain,status,created_at").eq("sender_email", sender.email);
  const doneKeys = new Set((done || []).filter((d) => d.status !== "failed").map((d) => d.domain));

  const client = new ImapFlow({
    host: "imap.gmail.com", port: 993, secure: true,
    auth: { user: sender.email, pass: sender.app_password }, logger: false,
  });
  await client.connect();
  try {
    const boxes = await client.list();
    const sentPath = boxes.find((b) => b.specialUse === "\\Sent")?.path || "[Gmail]/Sent Mail";

    // 3) Sent Mail: har thread ki meri aakhri email
    const lastMineByKey = new Map();
    {
      const lock = await client.getMailboxLock(sentPath);
      try {
        const since = new Date(now - MAX_AGE_DAYS * 86400000);
        const uids = ((await client.search({ since }, { uid: true })) || []).slice(-600);
        if (uids.length) {
          for await (const m of client.fetch(uids, { uid: true, envelope: true }, { uid: true })) {
            const env = m.envelope || {};
            const addrs = (env.to || []).map((t) => String(t.address || "").toLowerCase()).filter((a) => a && a !== self);
            if (!addrs.length || !env.date) continue;
            res.scanned++;
            const key = keyFor(addrs, env.subject);
            if (!key || doneKeys.has(key) || ctx.blacklist.has(key)) continue;
            const d = new Date(env.date);
            const prev = lastMineByKey.get(key);
            if (!prev || d > prev.date) {
              lastMineByKey.set(key, {
                key, uid: m.uid, date: d, subject: env.subject || "", messageId: env.messageId || "",
                to: addrs, toName: env.to?.[0]?.name || "",
              });
            }
          }
        }
      } finally { lock.release(); }
    }

    // 4) sirf wo jin ki meri last email >= 10 din purani hai
    const aged = [...lastMineByKey.values()].filter((c) => now - c.date.getTime() >= WAIT_DAYS * 86400000);
    if (!aged.length) return res;

    // 5) INBOX: kya unhon ne meri last email ke BAAD kuch likha?
    const due = [];
    {
      const lock = await client.getMailboxLock("INBOX");
      try {
        const since = new Date(now - (MAX_AGE_DAYS + 20) * 86400000);
        for (const c of aged) {
          const ids = new Set();
          const add = async (q) => { for (const id of ((await client.search({ since, ...q }, { uid: true })) || []).slice(-30)) ids.add(id); };
          for (const a of c.to) await add({ from: a });
          const d = domOf(c.to[0]);
          if (d && !FREE_DOMAINS.has(d)) await add({ from: d });
          if (normSubject(c.subject)) await add({ subject: normSubject(c.subject) });

          let theirs = null;
          if (ids.size) {
            for await (const m of client.fetch([...ids], { uid: true, envelope: true }, { uid: true })) {
              const from = m.envelope?.from?.[0]?.address?.toLowerCase() || "";
              if (!from || from === self || !m.envelope?.date) continue;
              const cl = classifyMessage({ from, subject: m.envelope.subject || "", autoHeader: "" });
              if (cl.isBounce || cl.isAuto) continue;
              const dt = new Date(m.envelope.date);
              if (!theirs || dt > theirs.date) theirs = { uid: m.uid, date: dt, from, name: m.envelope.from[0].name || "" };
            }
          }
          if (!theirs) continue; // unhon ne kabhi reply nahi kiya -> ye wala flow nahi
          if (theirs.date.getTime() < (firstSent.get(c.key) || 0)) continue;
          if (theirs.date >= c.date) continue; // unhon ne meri last reply ke baad likha hai -> ab meri bari hai
          due.push({ ...c, theirs });
        }

        // jis ne "not interested / unsubscribe" likha ho usay follow-up nahi
        for (const c of [...due]) {
          const one = await client.fetchOne(c.theirs.uid, { source: true }, { uid: true });
          const txt = stripQuoted(plainText(one?.source ? one.source.toString("utf8") : "")).slice(0, 2500);
          if (DECLINED.test(txt)) {
            due.splice(due.indexOf(c), 1);
            res.skipped++;
            if (!opts.dryRun) await sb.from("outreach_thread_followups").insert({
              sender_email: sender.email, domain: c.key, recipient_email: c.to[0], subject: c.subject,
              last_message_id: c.messageId, last_my_at: c.date.toISOString(), status: "skipped", error_msg: "They declined / unsubscribe",
            });
          }
        }
      } finally { lock.release(); }
    }

    due.sort((a, b) => a.date - b.date);
    for (const c of due) {
      res.due.push({
        sender: sender.email, to: c.to.join(", "), domain: c.key, subject: c.subject,
        lastMineAt: c.date.toISOString(), daysSince: Math.floor((now - c.date.getTime()) / 86400000),
      });
    }
    if (opts.dryRun) return res;

    // 6) bhejo
    const tx = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user: sender.email, pass: sender.app_password } });
    const lock = await client.getMailboxLock(sentPath);
    try {
      for (const c of due) {
        if (opts.sentTotal.n >= MAX_PER_RUN || Date.now() - opts.t0 > TIME_BUDGET_MS) break;
        if (c.to.some((a) => ctx.bad.has(a))) { res.skipped++; continue; }

        // is thread ko "claim" karo taake double send na ho
        const { error: cErr } = await sb.from("outreach_thread_followups").insert({
          sender_email: sender.email, domain: c.key, recipient_email: c.to[0], subject: c.subject,
          last_message_id: c.messageId, last_my_at: c.date.toISOString(), status: "sending",
        });
        if (cErr) { res.skipped++; continue; } // unique violation = pehle se hai

        try {
          const one = await client.fetchOne(c.uid, { source: true }, { uid: true });
          const raw = one?.source ? one.source.toString("utf8") : "";
          const text = await composeFollowup({
            toName: c.toName || c.theirs.name, lastMine: raw, lastMineDate: c.date, senderEmail: sender.email, useAI: true,
          });
          const refs = [headerOf(raw, "References") || headerOf(raw, "In-Reply-To"), c.messageId].filter(Boolean).join(" ").trim();
          await tx.sendMail({
            from: `${SENDER_NAME} <${sender.email}>`,
            to: c.to,
            subject: /^\s*re\s*:/i.test(c.subject) ? c.subject : `Re: ${c.subject}`,
            text,
            inReplyTo: c.messageId || undefined,
            references: refs || undefined,
            headers: { "X-Thread-Followup": "1" },
          });
          await sb.from("outreach_thread_followups").update({ status: "sent", sent_at: new Date().toISOString(), body: text }).eq("sender_email", sender.email).eq("domain", c.key);
          res.sent++; opts.sentTotal.n++;
        } catch (e) {
          await sb.from("outreach_thread_followups").delete().eq("sender_email", sender.email).eq("domain", c.key).eq("status", "sending");
          res.errors.push(`${c.to[0]}: ${e?.message || e}`);
        }
      }
    } finally { lock.release(); }
  } finally {
    await client.logout().catch(() => {});
  }
  return res;
}

/* ---------------- handler ---------------- */

export default async function handler(req, res) {
  const auth = req.headers.authorization || "";
  const secret = process.env.CRON_SECRET;
  const isVercelCron = Boolean(req.headers["x-vercel-cron"]);
  const isSameOrigin = req.headers["sec-fetch-site"] === "same-origin";
  if (secret && !isVercelCron && !isSameOrigin && auth !== `Bearer ${secret}`) {
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }

  const body = req.body && typeof req.body === "object" ? req.body : {};
  const out = { ok: true, dryRun: false, scanned: 0, due: [], sent: 0, skipped: 0, errors: [] };

  try {
    if (body.action === "list" || req.query?.action === "list") {
      const { data, error } = await sb.from("outreach_thread_followups")
        .select("sender_email,domain,recipient_email,subject,status,last_my_at,sent_at,error_msg")
        .order("created_at", { ascending: false }).limit(100);
      if (error) throw error;
      return res.status(200).json({ ok: true, items: data || [] });
    }

    out.dryRun = body.dry_run === true || req.query?.dry_run === "1";
    const wanted = String(body.sender_email || "").trim().toLowerCase();
    let q = sb.from("outreach_senders").select("email,app_password,active");
    if (wanted) q = q.eq("email", wanted);
    const { data: senders, error: sErr } = await q;
    if (sErr) throw sErr;
    const active = (senders || []).filter((s) => s.app_password && s.active !== false);
    if (!active.length) return res.status(200).json({ ...out, warning: "Koi active Gmail sender nahi mila." });

    const [{ data: bl }, { data: bad }] = await Promise.all([
      sb.from("outreach_blacklist").select("domain"),
      sb.from("bad_emails").select("email"),
    ]);
    const ctx = {
      blacklist: new Set((bl || []).map((x) => cDom(x.domain))),
      bad: new Set((bad || []).map((x) => String(x.email || "").toLowerCase())),
    };
    const opts = { dryRun: out.dryRun, t0: Date.now(), sentTotal: { n: 0 } };

    for (const s of active) {
      if (Date.now() - opts.t0 > TIME_BUDGET_MS) break;
      try {
        const r = await processSender(s, ctx, opts);
        out.scanned += r.scanned; out.sent += r.sent; out.skipped += r.skipped;
        out.due.push(...r.due); out.errors.push(...r.errors);
      } catch (e) {
        out.errors.push(`${s.email}: ${e?.message || e}`);
      }
    }
    return res.status(200).json(out);
  } catch (e) {
    return res.status(200).json({ ...out, ok: false, error: String(e?.message || e) });
  }
}
