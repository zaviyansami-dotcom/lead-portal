import nodemailer from "nodemailer";
import { createClient } from "@supabase/supabase-js";

export const config = { maxDuration: 30 };

const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

/* ===== text helpers copied exactly from the dashboard ===== */
const SPAM_LOG=new Set();
const SPAM_SWAPS=[
  ["lowest price","competitive price"],["best price","competitive price"],["once in a lifetime","rare"],["special promotion","special arrangement"],
  ["don't miss out","worth a look"],["buy backlinks","get backlinks"],["buying links","getting links"],["buy links","get links"],
  ["limited time","for now"],["no obligation","no pressure"],["earn money","grow revenue"],["make money","grow revenue"],
  ["click here","see the link"],["double your","grow your"],["order now","get in touch"],["apply now","get in touch"],
  ["act now","when you have a moment"],["risk-free","low-risk"],["guaranteed","assured"],["guarantee","assurance"],
  ["unbeatable","competitive"],["incredible","great"],["discount","reduced rate"],["amazing","great"],["miracle","strong"],
  ["instant","quick"],["urgent","time-sensitive"],["cheap","affordable"],["100%","fully"],["asap","soon"],["free","complimentary"]
];
const SPAM_CAPS_OK=new Set(["SEO","HTML","HTTP","HTTPS","URL","DNS","GMAIL"]);
function softenSpam(text){
  let out=String(text||"");
  for(const [bad,good] of SPAM_SWAPS){
    const re=new RegExp("(?<![A-Za-z0-9])"+bad.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+"(?![A-Za-z0-9])","gi");
    out=out.replace(re,m=>{SPAM_LOG.add(m.toLowerCase());return m[0]===m[0].toUpperCase()&&m[0]!==m[0].toLowerCase()?good[0].toUpperCase()+good.slice(1):good});
  }
  out=out.replace(/\b[A-Z]{4,}\b/g,w=>{if(SPAM_CAPS_OK.has(w))return w;SPAM_LOG.add(w);return w[0]+w.slice(1).toLowerCase()});
  return out.replace(/!{2,}/g,"!").replace(/\?{2,}/g,"?");
}
function cleanPitchText(text){
  let out=String(text||"");
  for(let g=0;g<25&&out.includes("{")&&out.includes("}");g++){
    out=out.replace(/\{([^{}]+)\}/g,(_,opts)=>String(opts.split("|")[0]||"").trim());
  }
  out=out
    .replace(/[{}|]/g," ")
    .replace(/(?<!Z)&(?!U)/g," and ")
    .replace(/[#$^*~`<>]/g,"")
    .replace(/\n{3,}/g,"\n\n")
    .replace(/[ \t]{2,}/g," ")
    .trim();
  return softenSpam(out);
}
const PV_SUBJECT=[
  "Guest post options for {d}",
  "Guest posts for {d}",
  "Guest post ideas for {d}",
  "Link and guest post options for {d}",
  "A quick idea for {d}'s rankings",
  "Ranking higher without ad spend, {d}",
  "Guest post sites for {d}'s category",
  "Options to grow {d}'s rankings",
  "Guest posting options for {d}",
  "Idea to rank {d} higher on Google",
  "{d}: guest post options",
  "Guest articles and links for {d}",
  "Quick idea for {d}",
  "Sites that fit {d}'s category",
  "Rank higher on Google, {d}",
  "Guest post sheet for {d}",
  "A list of guest post sites for {d}",
  "Guest post choices for {d}",
  "Organic growth idea for {d}",
  "Guest post and link options, {d}"
];

const PV_GREET=["Hi {d} team,","Hello {d} team,","Hi {d} Team,","Hello {d} Team,","Good day {d} team,","Dear {d} team,"];

const PV_INTRO=[
  "I help businesses get guest posts and links on real websites, which is one of the quickest ways to rank higher on Google without paying for ads every month.",
  "I help businesses get guest posts and links on real websites. It's one of the fastest ways to rank higher on Google without paying for ads each month.",
  "My work is getting businesses guest posts and links on real websites, one of the quickest ways to climb Google rankings without monthly ad spend.",
  "I help businesses secure guest posts and links on real websites, a fast way to rank higher on Google without paying for ads every month.",
  "I get businesses guest posts and links on real websites. It's among the quickest ways to rank higher on Google without a monthly ad bill.",
  "I help businesses place guest posts and links on real websites, which is one of the quickest routes to higher Google rankings without paying for ads every month.",
  "I work with businesses to land guest posts and links on real websites, one of the quickest ways to rank higher on Google with no monthly ad spend.",
  "I help businesses get their guest posts and links published on real websites. It's one of the quickest ways to rank higher on Google, with no need to pay for ads every month.",
  "I help businesses get guest posts and links on real websites, which is among the fastest ways to rank higher on Google without paying for ads monthly.",
  "Helping businesses get guest posts and links on real websites is what I do, and it's one of the quickest ways to rank higher on Google without monthly ad costs.",
  "I help businesses get guest posts and links on genuine websites, one of the quickest ways to rank higher on Google without paying for ads every month.",
  "I assist businesses in getting guest posts and links on real websites, which is one of the quickest ways to rank higher on Google without ads every month.",
  "I help businesses obtain guest posts and links on real websites. This is one of the quickest ways to rank higher on Google and you don't pay for ads every month.",
  "I help businesses get guest posts and links on real websites, a quick way to rank higher on Google without a recurring ad budget."
];

const PV_SHEET=[
  "I've put together a Google Sheet of sites that fit your category. For each site it shows the DR, monthly traffic, price and delivery time, so you can pick only what suits your budget.",
  "I have prepared a Google Sheet of sites that suit your category. Each site lists its DR, monthly traffic, price and delivery time, so you can choose only what fits your budget.",
  "I made a Google Sheet of sites that match your category. It shows the DR, monthly traffic, price and delivery time for each one, so you can pick just what suits your budget.",
  "There's a Google Sheet I've built with sites that fit your category. Every site has its DR, monthly traffic, price and delivery time listed, so you can select only what works for your budget.",
  "I've collected sites that fit your category in a Google Sheet. For each one you'll see DR, monthly traffic, price and delivery time, so you can choose only what suits your budget.",
  "I put together a Google Sheet of sites relevant to your category. It includes each site's DR, monthly traffic, price and delivery time, so you can pick only the ones that fit your budget.",
  "A Google Sheet of sites that fit your category is ready. It lists the DR, monthly traffic, price and delivery time of each site, so you can pick only what suits your budget.",
  "I've prepared a Google Sheet with sites that fit your category. For every site you can see DR, monthly traffic, price and delivery time, then pick only what suits your budget.",
  "I've compiled a Google Sheet of sites that suit your category, showing DR, monthly traffic, price and delivery time for each, so you only choose what fits your budget.",
  "My Google Sheet has sites that fit your category, with the DR, monthly traffic, price and delivery time of each one, so you can pick only what suits your budget.",
  "I've set up a Google Sheet of sites that match your category. Each site shows its DR, monthly traffic, price and delivery time, so you can pick only what suits your budget.",
  "I've built a Google Sheet of sites that are right for your category. DR, monthly traffic, price and delivery time are listed for each, so you can pick only what suits your budget."
];

const PV_CTA=[
  "Want me to send it over? Just reply \"yes.\"",
  "Shall I send it over? Just reply \"yes.\"",
  "Would you like me to send it? Just reply \"yes.\"",
  "Want the sheet? Just reply \"yes.\"",
  "Should I send it to you? A simple \"yes\" is enough.",
  "Happy to send it over, just reply \"yes.\"",
  "Want me to share it with you? Just reply \"yes.\"",
  "Can I send it over? Just reply \"yes.\"",
  "If you'd like it, just reply \"yes\" and I'll send it over.",
  "Would you like to see it? Just reply \"yes\" and I'll send it."
];

const PV_OPTOUT=[
  "Not interested? Tell me and I won't email again.",
  "If this isn't relevant, just let me know and I won't follow up.",
  "Not a fit? Just tell me and I'll stop emailing.",
  "If you'd rather not hear from me, tell me and I won't email again.",
  "Not relevant? A quick reply and I'll stop here.",
  "No worries if it's not for you, just tell me and I won't follow up."
];

const PV_CLOSE=["Best,","Best regards,","Kind regards,","Warm regards,","Thanks,","Regards,"];
const isJunkEmail=e=>{
  const s=String(e||"").trim().toLowerCase();
  if(!s||!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(s))return true;
  if(/^(noreply|no-reply|donotreply|do-not-reply|mailer-daemon|postmaster|bounce|bounces|autoresponder|daemon|exemple|example|you|yourname|name|email|user|username|test)@/.test(s))return true;
  if(/@(sentry(-next)?\.wixpress\.com|wixpress\.com|sentry\.io|example\.(com|org|net)|monsite\.com|domain\.com|yourdomain\.com|yourbusiness\.com|company\.com|test\.com|localhost|mailinator\.com|tempmail\.com|10minutemail\.com|trashmail\.com|yopmail\.com)($|\.)/.test(s))return true;
  if(/^[0-9a-f]{24,64}@/.test(s)||/@[0-9]+px/.test(s)||/@[23]x/.test(s)||/(^|\\)?u00(3e|3c|26)/.test(s))return true;
  if(/\.(avif|png|jpe?g|gif|svg|webp|ico|bmp|tiff|css|js|woff2?|ttf|eot|map|mp4|pdf)$/i.test(s))return true;
  return false;
};
const cEm=s=>[...new Set((String(s||"").replace(/mailto:/gi," ").replace(/\s*(\[at\]|\(at\)|\sat\s)\s*/gi,"@").replace(/\s*(\[dot\]|\(dot\)|\sdot\s)\s*/gi,".").match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g)||[]).map(e=>e.trim().toLowerCase().replace(/\.+$/,"")).filter(e=>!isJunkEmail(e)))].join(", ");
const splitEms=s=>cEm(s).split(", ").filter(Boolean);
const cDom=s=>String(s||"").trim().toLowerCase().replace(/^mailto:/i,"").replace(/^(https?:\/\/)+/i,"").replace(/^www\./i,"").split(/[\/?#\s]/)[0].replace(/\.+$/,"");

/* ===================== SERVER LOGIC ===================== */
const KHI_MS = 5 * 3600 * 1000; // Asia/Karachi = UTC+5 (no DST)
const ymdK = (d) => new Date(new Date(d).getTime() + KHI_MS).toISOString().slice(0, 10);
const dmyK = (d) => { const [y, m, dd] = ymdK(d).split("-"); return `${dd}/${m}/${y}`; };
const hourK = (d) => new Date(new Date(d).getTime() + KHI_MS).getUTCHours();

const BAD_TLD = /\.(gov|edu|mil)(\.[a-z]{2})?$|\.ac\.[a-z]{2}$/i; // government, military, universities
const AUTH_ERR = /invalid login|535|badcredentials|username and password|app.?password/i;
const FALLBACK_SUBJECT = (d) => `Guest post options for ${d}`;
const FALLBACK_BODY = (d) => cleanPitchText(`Hi ${d} team,

I help businesses get guest posts and links on real websites, which is one of the quickest ways to rank higher on Google without paying for ads every month.

I've put together a Google Sheet of sites that fit your category. For each site it shows the DR, monthly traffic, price and delivery time, so you can pick only what suits your budget.

Want me to send it over? Just reply "yes."

Best,
Sami Kamal
Z&U Link Building Agency

P.S. Not interested? Tell me and I won't email again.`);

const REMINDER_COPY = [
  (d) => `Hi there,

I wanted to follow up on my earlier email about guest post and link placements for ${d}.

I have a Google Sheet of sites that fit your category, with DR, monthly traffic, price and delivery time for each. Just reply "yes" and I'll send it over.`,
  (d) => `Hi there,

Just checking in, in case my last email got buried. I can share a short list of guest post sites relevant to ${d}, with DR, traffic and pricing, whenever it's useful.

A simple "yes" is all I need.`,
  (d) => `Hello,

I know inboxes get busy, so a quick reminder about my earlier note. If guest posts or links could help ${d} rank better on Google, I'd be glad to send over the options and prices.

Just reply "yes" and I'll share the sheet.`,
  (d) => `Hi,

Following up once more on the guest post options I mentioned for ${d}. The sheet is ready, so if you'd like to see the sites, DR, traffic and prices, just reply "yes".

If the timing isn't right, no problem at all.`,
  (d) => `Hi there,

A short reminder: I still have the guest post sheet ready for ${d}, with each site's DR, monthly traffic, price and turnaround time.

Would you like me to send it? A quick "yes" is enough.`,
  (d) => `Hi,

This is my last note on this. If guest posts or links aren't a priority for ${d} right now, no worries and I won't email again. If you'd like the sheet of options, just reply "yes" and I'll send it straight away.`,
];

function reminderBody(domain, n = 1) {
  const i = Math.min(Math.max(Number(n) || 1, 1), REMINDER_COPY.length) - 1;
  return cleanPitchText(`${REMINDER_COPY[i](domain)}

Best regards,
Sami Kamal
Z&U Link Building Agency`);
}

/* ---- reminder cycle: every 6 days, max 6 reminders, then blacklist ---- */
const REMINDER_GAP_MS = 6 * 86400000;
const MAX_REMINDERS = 6;

function reminderStates(queue) {
  const m = new Map();
  for (const r of queue) {
    const rec = String(r.recipient_email || "").trim().toLowerCase();
    if (!rec) continue;
    const st = m.get(rec) || { initial: null, sentCount: 0, pending: false, lastMs: 0, domain: r.domain, sender: r.sender_email, subj: "" };
    const t = new Date(r.sent_at || r.created_at || 0).getTime();
    if (!r.is_reminder) {
      if (r.status === "sent") { st.initial = r; st.subj = r.subject || ""; st.sender = r.sender_email; st.domain = r.domain; if (t > st.lastMs) st.lastMs = t; }
    } else if (r.status === "sent") {
      st.sentCount++; if (t > st.lastMs) st.lastMs = t;
    } else if (r.status === "pending" || r.status === "sending") {
      st.pending = true;
    }
    m.set(rec, st);
  }
  return m;
}

export function findExhaustedDomains(rawQueue, blacklist, now = new Date()) {
  const queue = rawQueue.map((r) => (r.status === "replied" && !isHumanReplyRow(r) ? { ...r, status: "sent" } : r));
  const nowMs = Date.parse(ymdK(now) + "T23:59:59Z");
  const replied = new Set(queue.filter(isHumanReplyRow).map((r) => cDom(r.domain)));
  const byDom = new Map();
  for (const st of reminderStates(queue).values()) {
    if (!st.initial) continue;
    const d = cDom(st.domain);
    if (!byDom.has(d)) byDom.set(d, []);
    byDom.get(d).push(st);
  }
  const out = [];
  for (const [d, list] of byDom) {
    if (!d || blacklist.has(d) || replied.has(d) || !list.length) continue;
    if (list.every((st) => !st.pending && st.sentCount >= MAX_REMINDERS && nowMs - st.lastMs >= REMINDER_GAP_MS)) out.push(d);
  }
  return out;
}

/* ---- email must be complete & clean before it is ever scheduled ---- */
function looksBroken(subject, body) {
  const t = `${subject}\n${body}`;
  if (!String(subject || "").trim() || String(body || "").trim().length < 60) return true;
  return /\{\{|\}\}|\{d\}|\[Domain|\[Website|\[First|undefined|\bnull\b|\bNaN\b/i.test(t);
}

const rnd = (arr) => arr[Math.floor(Math.random() * arr.length)];
function buildPitch(domain, used) {
  const d = String(domain || "").trim() || "your website";
  for (let attempt = 0; attempt < 30; attempt++) {
    const [subj, greet, intro, sheet, cta, optout, close] = [PV_SUBJECT, PV_GREET, PV_INTRO, PV_SHEET, PV_CTA, PV_OPTOUT, PV_CLOSE]
      .map((a) => rnd(a).split("{d}").join(d));
    const body = cleanPitchText(`${greet}\n\n${intro}\n\n${sheet}\n\n${cta}\n\n${close}\nSami Kamal\nZ&U Link Building Agency\n\nP.S. ${optout}`);
    const subject = cleanPitchText(subj);
    const fp = subject + "||" + body.split(d).join("");
    if (!used.has(fp) || attempt === 29) {
      used.add(fp);
      if (looksBroken(subject, body)) break;
      return { subject, body };
    }
  }
  return { subject: FALLBACK_SUBJECT(d), body: FALLBACK_BODY(d) };
}

function warmupInfo(sender, queue, today) {
  const email = sender.email;
  const hasLogs = queue.some((r) => r.sender_email === email && ["sent", "pending", "replied", "bounced"].includes(r.status));
  let base = String(sender.warmup_start || today).slice(0, 10);
  if (!hasLogs && base < today) base = today;
  const days = Math.max(1, Math.floor((Date.parse(today + "T00:00:00Z") - Date.parse(base + "T00:00:00Z")) / 86400000) + 1);
  return { days, cap: days <= 7 ? 15 : days <= 14 ? 30 : days <= 21 ? 50 : days <= 28 ? 75 : 85 };
}

const isHumanReplyRow = (row) =>
  row?.status === "replied" &&
  !/auto-reply|autoreply|out of office|vacation|automatic reply|mailer-daemon|delivery status/i.test(String(row.error_msg || "").toLowerCase());

/**
 * Pure planner: decides who gets which email today. No network except dnsStatus().
 * dnsStatus(host) -> true (live) | false (definitely dead) | null (unknown, try later)
 */
export async function planBatch({ senders, queue: rawQueue, blacklist, badEmails, loadSites, dnsStatus, now = new Date(), maxPages = 12 }) {
  const queue = rawQueue.map((r) => (r.status === "replied" && !isHumanReplyRow(r) ? { ...r, status: "sent" } : r));
  const today = ymdK(now);
  const out = { items: [], deadEmails: [], deferredDomains: 0, remindersPlanned: 0 };
  const remNo = new Map();

  // ---- quota per sender (sent+pending+replied+bounced scheduled today count) ----
  const remaining = new Map();
  let totalRemaining = 0;
  for (const s of senders) {
    const w = warmupInfo(s, queue, today);
    const used = queue.filter(
      (r) => r.sender_email === s.email && ["sent", "pending", "replied", "bounced"].includes(r.status) && r.scheduled_at && ymdK(r.scheduled_at) === today
    ).length;
    const rem = Math.max(0, w.cap - used);
    remaining.set(s.email, rem);
    totalRemaining += rem;
  }
  if (!totalRemaining) return { ...out, reason: "Aaj ki Gmail limit poori hai" };

  const handled = new Set(
    queue
      .filter((r) => !r.is_reminder)
      .map((r) => String(r.recipient_email || "").trim().toLowerCase())
  );
  const repliedDomains = new Set(queue.filter(isHumanReplyRow).map((r) => cDom(r.domain)));
  const domainSender = new Map();
  for (const r of queue) if (r.scheduled_at && ymdK(r.scheduled_at) === today && r.domain && r.sender_email) domainSender.set(cDom(r.domain), r.sender_email);

  // ---- candidates: oldest sites first ----
  const need = totalRemaining * 2;
  let collected = 0;
  const shortlisted = [];
  for (let page = 0; page < maxPages && collected < need; page++) {
    const rows = await loadSites(page * 500, 500);
    if (!rows?.length) break;
    for (const row of rows) {
      const dom = String(row.domain || "").trim(), dKey = cDom(dom);
      if (!dom || !dKey || blacklist.has(dKey) || repliedDomains.has(dKey) || BAD_TLD.test(dKey)) continue;
      const ems = splitEms(row.emails).filter((e) => !handled.has(e) && !badEmails.has(e));
      if (!ems.length) continue;
      shortlisted.push({ domain: dom, dKey, emails: ems });
      collected += ems.length;
      if (collected >= need) break;
    }
  }

  // ---- DNS check (dead -> recorded, unknown -> skipped this time) ----
  const hosts = [...new Set(shortlisted.flatMap((x) => x.emails.map((e) => e.split("@")[1])).filter(Boolean))];
  const dns = new Map();
  let idx = 0;
  await Promise.all(
    Array.from({ length: Math.min(25, hosts.length) }, async () => {
      while (idx < hosts.length) { const h = hosts[idx++]; dns.set(h, await dnsStatus(h)); }
    })
  );
  const candidates = [];
  for (const it of shortlisted) {
    const live = [];
    for (const e of it.emails) {
      const st = dns.get(e.split("@")[1]);
      if (st === true) live.push(e);
      else if (st === false) out.deadEmails.push({ email: e, domain: it.domain });
    }
    if (live.length) candidates.push({ domain: it.domain, dKey: it.dKey, emails: live });
  }

  // ---- assignment (same rules as dashboard: one domain = one Gmail, quota respected) ----
  const order = senders.map((s) => s.email);
  let rr = 0;
  const assign = (domStr, emailList, isRem, fixedSender, parentSubj) => {
    const dKey = cDom(domStr);
    const ems = isRem ? emailList : emailList.filter((e) => !handled.has(e.toLowerCase()));
    if (!ems.length) return true;
    let chosen = domainSender.get(dKey) || (fixedSender && remaining.has(fixedSender) ? fixedSender : "");
    if (chosen) {
      const avail = remaining.get(chosen) || 0;
      if (avail < ems.length) { out.deferredDomains++; return false; }
      remaining.set(chosen, avail - ems.length);
    } else {
      let placed = false;
      for (let a = 0; a < order.length; a++) {
        const cand = order[(rr + a) % order.length];
        const avail = remaining.get(cand) || 0;
        if (avail >= ems.length) { chosen = cand; remaining.set(cand, avail - ems.length); rr = (rr + a + 1) % order.length; placed = true; break; }
      }
      if (!placed) { out.deferredDomains++; return false; }
    }
    domainSender.set(dKey, chosen);
    for (const e of ems) {
      if (!isRem) handled.add(e.toLowerCase());
      out.items.push({ domain: domStr, email: e, sender_email: chosen, is_reminder: !!isRem, parent_subject: parentSubj || "", reminder_no: isRem ? (remNo.get(e.toLowerCase()) || 1) : 0 });
    }
    return true;
  };

  // reminders first: every 6 days, up to 6 reminders per recipient
  const nowMs = Date.parse(today + "T23:59:59Z");
  const remByDom = new Map();
  for (const [rec, st] of reminderStates(queue)) {
    if (!st.initial || st.pending || st.sentCount >= MAX_REMINDERS) continue;
    const d = cDom(st.domain);
    if (!d || blacklist.has(d) || BAD_TLD.test(d) || repliedDomains.has(d) || badEmails.has(rec) || !st.lastMs || nowMs - st.lastMs < REMINDER_GAP_MS) continue;
    const subj = String(st.subj || "").trim();
    if (!remByDom.has(d)) remByDom.set(d, { domain: st.domain, sender: st.sender, subj: /^re:/i.test(subj) ? subj : `Re: ${subj || "Guest post options"}`, emails: [] });
    remByDom.get(d).emails.push(rec);
    remNo.set(rec, st.sentCount + 1);
  }
  for (const g of remByDom.values()) if (assign(g.domain, [...new Set(g.emails)], true, g.sender, g.subj)) out.remindersPlanned += g.emails.length;

  // then fresh emails
  for (const c of candidates) assign(c.domain, c.emails, false, "", "");

  // interleave across Gmails so they rotate
  const buckets = order.map((e) => out.items.filter((x) => x.sender_email === e));
  const mixed = [];
  for (let more = true; more; ) { more = false; for (const b of buckets) if (b.length) { mixed.push(b.shift()); more = true; } }
  out.items = mixed;
  return out;
}

/* ---- turn plan into queue rows with unique, validated text and 55-65s gaps ---- */
export function buildRows(items, now = new Date(), test = false) {
  const used = new Set();
  const label = `Batch ${dmyK(now)} (Auto${test ? " TEST" : ""})`;
  let cursor = now.getTime() + 2 * 60000;
  const rows = [];
  let fixed = 0;
  items.forEach((it, i) => {
    let subject, body;
    if (it.is_reminder) {
      subject = cleanPitchText(it.parent_subject || `Re: Guest post options`);
      body = reminderBody(it.domain, it.reminder_no);
    } else {
      ({ subject, body } = buildPitch(it.domain, used));
    }
    if (looksBroken(subject, body)) { subject = FALLBACK_SUBJECT(it.domain); body = FALLBACK_BODY(it.domain); fixed++; }
    rows.push({
      sender_email: it.sender_email, domain: it.domain, recipient_email: it.email, batch_label: label, group_no: i + 1,
      subject, body, is_reminder: !!it.is_reminder, scheduled_at: new Date(cursor).toISOString(), status: "pending",
    });
    cursor += 55000 + Math.floor(Math.random() * 10001);
  });
  return { rows, fixed };
}

/* ===================== I/O ===================== */
async function allRows(make, size = 1000) {
  const all = [];
  for (let from = 0; ; from += size) {
    const { data, error } = await make().range(from, from + size - 1);
    if (error) throw error;
    all.push(...(data || []));
    if (!data || data.length < size) break;
  }
  return all;
}

async function dnsStatusReal(host) {
  let definitiveNo = 0;
  for (const type of ["MX", "A"]) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2500);
    try {
      const res = await fetch(`https://dns.google/resolve?name=${encodeURIComponent(host)}&type=${type}`, { signal: ctrl.signal });
      if (!res.ok) return null;
      const j = await res.json();
      if (Array.isArray(j.Answer) && j.Answer.length) return true;
      if (j.Status === 0 || j.Status === 3) definitiveNo++;
      else return null;
    } catch { return null; } finally { clearTimeout(t); }
  }
  return definitiveNo === 2 ? false : null;
}

async function smtpOk(sender) {
  try {
    const tr = nodemailer.createTransport({
      service: "gmail", auth: { user: sender.email, pass: sender.app_password },
      connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 10000,
    });
    await tr.verify();
    return true;
  } catch (e) {
    return AUTH_ERR.test(String(e?.message || e)) ? false : true; // network hiccup != bad password
  }
}

export default async function handler(req, res) {
  const auth = req.headers.authorization || "";
  const secret = process.env.CRON_SECRET;
  const isVercelCron = Boolean(req.headers["x-vercel-cron"]);
  const isSameOrigin = req.headers["sec-fetch-site"] === "same-origin";
  if (secret && !isVercelCron && !isSameOrigin && auth !== `Bearer ${secret}`) {
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }

  const now = new Date();
  const today = ymdK(now);
  const force = String(req.query?.force || "") === "1";
  const limitN = Math.max(0, Number(req.query?.limit || 0)) || 0; // test mode: ?limit=5
  const dry = String(req.query?.dry || "") === "1"; // ?dry=1 : only SHOW the plan, change nothing
  const startHour = Number(process.env.AUTO_HOUR ?? 19);
  const report = { ok: true, today, steps: [] };

  try {
    const { data: sendersAll, error: sErr } = await sb.from("outreach_senders").select("*");
    if (sErr) throw sErr;
    const active = (sendersAll || []).filter((s) => s.app_password && s.active !== false);
    if (!active.length) return res.status(200).json({ ...report, note: "Koi active Gmail nahi" });

    const queue = await allRows(() =>
      sb.from("outreach_queue")
        .select("id,sender_email,domain,recipient_email,batch_label,group_no,subject,is_reminder,scheduled_at,sent_at,replied_at,status,error_msg,created_at")
        .order("created_at", { ascending: false })
    );

    const createdToday = queue.some((r) => r.created_at && ymdK(r.created_at) === today && !/TEST/.test(String(r.batch_label || "")));
    const wantBatch = force || dry || (!createdToday && hourK(now) >= startHour);

    // ---------- 1. Gmail health: only verify who looks suspicious (or everyone when making a batch) ----------
    const suspicious = new Set(
      queue.filter((r) => r.status === "pending" && AUTH_ERR.test(String(r.error_msg || ""))).map((r) => r.sender_email)
    );
    const toCheck = active.filter((s) => wantBatch || suspicious.has(s.email));
    const health = new Map(active.map((s) => [s.email, true]));
    await Promise.all(toCheck.map(async (s) => health.set(s.email, await smtpOk(s))));
    const healthy = active.filter((s) => health.get(s.email));
    const failed = active.filter((s) => !health.get(s.email));
    report.failedGmails = failed.map((s) => s.email);
    if (!healthy.length) return res.status(200).json({ ...report, ok: false, note: "Koi bhi Gmail login nahi ho raha" });

    // ---------- 2. Batch of the day ----------
    let planned = 0, deferred = 0, fixed = 0, deadFound = 0;
    if (wantBatch) {
      const [{ data: bl }, badRows] = await Promise.all([
        sb.from("outreach_blacklist").select("domain"),
        allRows(() => sb.from("bad_emails").select("email").order("email")),
      ]);
      const blacklist = new Set((bl || []).map((x) => cDom(x.domain)));
      const badEmails = new Set(badRows.map((x) => String(x.email || "").toLowerCase()));

      // 6 reminders poore ho gaye aur phir bhi reply nahi aaya -> blacklist
      const exhausted = findExhaustedDomains(queue, blacklist, now);
      for (const d of exhausted) {
        const { error: bErr } = await sb.from("outreach_blacklist").upsert({ domain: d, reason: "No reply after 6 reminders" }, { onConflict: "domain" });
        if (!bErr) blacklist.add(d);
      }
      report.blacklistedNoReply = exhausted;

      const plan = await planBatch({
        senders: healthy, queue, blacklist, badEmails, now,
        dnsStatus: dnsStatusReal,
        loadSites: async (from, n) => {
          const { data, error } = await sb.from("sites").select("id,domain,emails,created_at").order("created_at", { ascending: true }).range(from, from + n - 1);
          if (error) throw error;
          return data;
        },
      });
      report.reason = plan.reason;
      deferred = plan.deferredDomains;

      if (dry) {
        return res.status(200).json({
          ...report, dryRun: true, wouldSchedule: plan.items.length, reminders: plan.remindersPlanned,
          deadEmails: plan.deadEmails.length, deferredDomains: plan.deferredDomains, reason: plan.reason,
          perGmail: plan.items.reduce((a, x) => ((a[x.sender_email] = (a[x.sender_email] || 0) + 1), a), {}),
          sample: plan.items.slice(0, 8).map((x) => ({ domain: x.domain, to: x.email, from: x.sender_email, reminder: x.is_reminder })),
          note: "DRY RUN: kuch save ya send nahi hua.",
        });
      }

      if (plan.deadEmails.length) {
        deadFound = plan.deadEmails.length;
        await sb.from("bad_emails").upsert(
          plan.deadEmails.map((d) => ({ email: d.email, domain: cDom(d.domain), reason: "Dead DNS (auto)" })), { onConflict: "email" }
        );
      }

      let items = plan.items;
      if (limitN) items = items.slice(0, limitN);
      if (items.length) {
        const built = buildRows(items, now, !!limitN);
        fixed = built.fixed;
        const isDup = (e) => e && (e.code === "23505" || /duplicate key|unique constraint/i.test(e.message || ""));
        let inserted = 0;
        for (let i = 0; i < built.rows.length; i += 200) {
          const chunk = built.rows.slice(i, i + 200);
          const { error } = await sb.from("outreach_queue").insert(chunk);
          if (!error) { inserted += chunk.length; continue; }
          if (!isDup(error)) throw error;
          // a duplicate inside the chunk: insert one by one, skip the duplicates only
          for (const row of chunk) {
            const r1 = await sb.from("outreach_queue").insert(row);
            if (!r1.error) inserted++;
            else if (!isDup(r1.error)) throw r1.error;
          }
        }
        planned = inserted;
      }
    }

    // ---------- 3. Move stuck mails of broken Gmails to healthy ones ----------
    let moved = 0;
    if (failed.length && !dry) {
      const failedSet = new Set(failed.map((s) => s.email));
      const stuck = queue.filter((r) => r.status === "pending" && failedSet.has(r.sender_email));
      const load = new Map(healthy.map((s) => {
        const w = warmupInfo(s, queue, today);
        const used = queue.filter((r) => r.sender_email === s.email && ["sent", "pending", "replied", "bounced"].includes(r.status) && r.scheduled_at && ymdK(r.scheduled_at) === today).length;
        return [s.email, Math.max(0, w.cap - used)];
      }));
      for (const r of stuck) {
        const best = [...load.entries()].sort((a, b) => b[1] - a[1])[0];
        if (!best || best[1] <= 0) break;
        const { error } = await sb.from("outreach_queue").update({ sender_email: best[0], error_msg: null }).eq("id", r.id).eq("status", "pending");
        if (!error) { load.set(best[0], best[1] - 1); moved++; }
      }
    }

    Object.assign(report, { planned, deferredDomains: deferred, deadEmailsSkipped: deadFound, textsAutoFixed: fixed, movedFromBrokenGmail: moved, batchMade: wantBatch });

    // ---------- 4. Daily summary mail (only when a batch was made) ----------
    if (wantBatch && (planned || failed.length)) {
      try {
        const s = healthy[0];
        const to = process.env.SUMMARY_EMAIL || s.email;
        const tr = nodemailer.createTransport({ service: "gmail", auth: { user: s.email, pass: s.app_password } });
        await tr.sendMail({
          from: s.email, to, subject: `Outreach auto report ${today}`,
          text: `Aaj ka auto batch (${today})\n\nSchedule hui: ${planned}\nDead email skip: ${deadFound}\nDeferred domains (limit): ${deferred}\nText auto-theek: ${fixed}\nBroken Gmail: ${failed.map((x) => x.email).join(", ") || "koi nahi"}\nBroken Gmail se move hui: ${moved}`,
        });
      } catch {}
    }
    return res.status(200).json(report);
  } catch (e) {
    return res.status(200).json({ ...report, ok: false, error: String(e?.message || e) });
  }
}
