// The 10 am "on leave / late in" report, in the office's own format:
//
//   Employee's On Leave as on 29-12-2026 :
//   1.Name : <name>
//   Designation : <designation>
//   Reason : SL
//   Comp Off : NA
//   Task Alloted : <who covers>
//   Note : LOP                       (only when there is one)
//
//   Employee late in as on 29/12/2026
//   1.<name>
//   2.<name> (Informed)
//
// It comes from the dashboard (approved / asked leave, HR's "On leave" ticks, late logins and late-coming permissions)
// and from the support mailbox: leave or late emails from staff who did not put it on the dashboard are read (IMAP)
// and their details pulled out by Claude.
//   Mailbox: CRM_IMAP_HOST, CRM_IMAP_PORT (993), CRM_IMAP_USER, CRM_IMAP_PASS – by default the dashboard's own
//   mailbox (CRM_SMTP_USER / CRM_SMTP_PASS, host smtp.… → imap.…).
const dmy = (d, sep = '-') => d.split('-').reverse().join(sep);

// rows: [{ name, designation, reason, compOff, task, note }], late: [{ name, informed }]
function format(date, rows, late) {
  const L = [`Employee's On Leave as on ${dmy(date)} :`];
  if (!rows.length) L.push('Nobody is on leave today.');
  rows.forEach((r, i) => {
    if (i) L.push('');
    L.push(`${i + 1}.Name : ${r.name}`, `Designation : ${r.designation || 'NA'}`, `Reason : ${r.reason || 'NA'}`, `Comp Off : ${r.compOff || 'NA'}`, `Task Alloted : ${r.task || 'NA'}`);
    if (r.note) L.push(`Note : ${r.note}`);
  });
  L.push('');
  L.push(`Employee late in as on ${dmy(date, '/')}`);
  if (!late.length) L.push('Nobody was late today.');
  late.forEach((x, i) => L.push(`${i + 1}.${x.name}${x.informed ? ' (Informed)' : ''}`));
  return L.join('\n');
}

function imapSettings() {
  const e = process.env;
  const user = e.CRM_IMAP_USER || e.CRM_SMTP_USER, pass = e.CRM_IMAP_PASS || e.CRM_SMTP_PASS;
  const host = e.CRM_IMAP_HOST || String(e.CRM_SMTP_HOST || '').replace(/^smtp\./i, 'imap.');
  return host && user && pass ? { host, port: Number(e.CRM_IMAP_PORT || 993), user, pass } : null;
}

// emails about leave / coming late / permission for the report date: ones that write the date (29-12-2026, 29/12/2026,
// 29.12.2026 – searched by the mail server, any time in the last 45 days) and ones sent since `sinceMs` (5 pm the day
// before, for "today" / "tomorrow"): [{ from, fromName, subject, text, at }]
const MAYBE = /leave|late|sick|unwell|fever|ill\b|permission|absent|not\s*(be\s*)?coming|won'?t\s*be|can'?t\s*come|delay|hospital|emergency|half\s*day|off\s*today|wfh|work\s*from\s*home/i;
async function readMailbox(sinceMs, date, staffMails = [], { limit = 150 } = {}) {
  const s = imapSettings();
  if (!s) throw new Error('the mailbox is not set up (CRM_IMAP_* or CRM_SMTP_* in .env)');
  const { ImapFlow } = require('imapflow');
  const { simpleParser } = require('mailparser');
  const client = new ImapFlow({ host: s.host, port: s.port, secure: s.port === 993, auth: { user: s.user, pass: s.pass }, logger: false });
  const out = [];
  await client.connect();
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      const [y, mo, dd] = date.split('-'), back = new Date(Date.parse(date) - 45 * 864e5);
      const dated = new Set(), staff = new Set(staffMails);
      for (const w of [`${dd}-${mo}-${y}`, `${dd}/${mo}/${y}`, `${dd}.${mo}.${y}`]) for (const u of (await client.search({ since: back, text: w }, { uid: true })) || []) dated.add(u);
      // a leave asked days before ("29th to 2nd"): staff emails of the last 15 days are read too
      const back15 = Date.parse(date + 'T00:00:00+05:30') - 15 * 864e5;
      const recent = (await client.search({ since: new Date(Math.min(sinceMs, back15) - 864e5) }, { uid: true })) || []; // IMAP SINCE is by day; the time is checked below
      const uids = [...new Set([...dated, ...recent])].sort((a, b) => a - b).slice(-limit);
      for await (const m of client.fetch(uids, { envelope: true, source: { maxLength: 200_000 } }, { uid: true })) {
        const at = m.envelope?.date ? new Date(m.envelope.date).getTime() : 0;
        const sender = String(m.envelope?.from?.[0]?.address || '').toLowerCase();
        if (!dated.has(m.uid) && at && at < sinceMs && !(staff.has(sender) && at >= back15)) continue;
        if (!dated.has(m.uid) && staff.size && !staff.has(sender) && !MAYBE.test(m.envelope?.subject || '')) continue; // a customer email
        const p = await simpleParser(m.source);
        const from = p.from?.value?.[0] || {};
        const text = String(p.text || '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
        if (!MAYBE.test(`${p.subject || ''} ${text.slice(0, 2000)}`)) continue;
        out.push({ from: String(from.address || '').toLowerCase(), fromName: from.name || '', subject: p.subject || '', text: text.slice(0, 1500), at: at || (p.date ? p.date.getTime() : 0) });
      }
    } finally { lock.release(); }
  } finally { await client.logout().catch(() => {}); }
  return out;
}

// Claude reads the emails and says who is on leave / coming late today, matched to the staff list
async function extract(date, mails, staff) {
  if (!mails.length) return [];
  const Anthropic = require('@anthropic-ai/sdk');
  const { z } = require('zod');
  const { betaZodOutputFormat } = require('@anthropic-ai/sdk/helpers/beta/zod');
  const Item = z.object({
    mail: z.number().describe('The number of the email this came from'),
    staff: z.string().describe('The employee, exactly as written in the staff list; empty if they are not in it'),
    name: z.string().describe('The employee name as written in the email'),
    days: z.array(z.string()).describe('Every date (YYYY-MM-DD) this person is on leave or late, worked out from the email: "tomorrow" = the day after it was sent, "29th to 2nd Jan" = every day from 29 Dec to 2 Jan'),
    quote: z.string().describe('The exact words in the email that say it'),
    kind: z.enum(['leave', 'late', 'none']).describe('leave = not coming (full or half day) on the report date; late = coming late on the report date; none = not about the report date or not leave / late'),
    reason: z.string().describe('SL (sick), CL (casual / personal / family), ML (medical / maternity), EL, LOP (unpaid), Half Day, or a short word; empty if not said'),
    compOff: z.string().describe('"Yes" or the comp-off date if they take it as comp-off, else empty'),
    task: z.string().describe('Who their work is handed to, if the email says; else empty'),
  });
  const Out = z.object({ items: z.array(Item) });
  const list = staff.map((u) => `${u.name} <${u.email || ''}>${u.designation ? ' – ' + u.designation : ''}`).join('\n');
  const body = mails.map((m, i) => `#${i + 1} From: ${m.fromName} <${m.from}>  Sent: ${new Date(m.at).toISOString()}\nSubject: ${m.subject}\n${m.text}`).join('\n\n---\n\n');
  const client = new Anthropic();
  const res = await client.beta.messages.parse({
    model: process.env.AI_MODEL || 'claude-opus-5-5',
    max_tokens: 4000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: `You read emails sent to an office's support mailbox and find employees who are on leave, or coming late, on ${date} (India time). An email sent the evening before about "tomorrow" counts, and so does an email (sent any day) that writes the report date. A permission to come late counts as late. A leave over several days counts on every day in it, even if asked days before. Match each person to the staff list by email address or name. Ignore emails from customers, vendors and newsletters. Use only what the emails clearly say: an email about a leave on another date, a leave already over, a cancelled leave, or that only mentions the word leave is none – never guess.`,
    output_config: { effort: 'medium', format: betaZodOutputFormat(Out) },
    messages: [{ role: 'user', content: `Report date: ${date}\n\nStaff list:\n${list}\n\nEmails:\n\n${body}` }],
  });
  if (res.stop_reason === 'refusal' || !res.parsed_output) return [];
  return res.parsed_output.items.filter((x) => x.kind !== 'none' && mails[x.mail - 1] && (x.days || []).includes(date)).map((x) => ({ ...x, from: mails[x.mail - 1].from }));
}

module.exports = { format, readMailbox, extract, imapSettings, dmy };
