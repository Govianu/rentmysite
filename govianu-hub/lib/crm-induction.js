// Department induction (Department → Induction): what a new employee needs to know to start work in their department.
// Built from what the dashboard already knows: the department's daily tasks, its trackers in the department sheet
// (tab names, columns, how many rows), the team's own linked sheets (tabs and columns) and its projects.
// HR / admin can have it written up in full by the AI assistant, and edit and save it; otherwise a plain version is made.
// Customer names, phone numbers and emails never go into it: only tab names, column headings and counts.
'use strict';

const PURPOSE = {
  sales: 'Sales turns enquiries into site visits, meetings and bookings for Govianu’s projects. You call new and old leads, share project details, fix and attend site visits, follow up interested clients and keep every call outcome in the lead sheet and the CRM.',
  hrop: 'HR and Operations hires and looks after the team: interviews, joining formalities, attendance, leave and permissions, the 3-hourly updates, and the office’s day-to-day operations and common tasks.',
  legal: 'Legal handles land and project paperwork: title checks, agreements (JV, sale, rental), court cases, approvals and licences from government offices, and liaison with advocates and the sub-registrar.',
  digital: 'Digital Marketing brings in enquiries online: social media posts and reels, ads, the website and Google Business profile, and passing every new lead to Sales.',
  architecture: 'Architecture designs the projects: drawings, approval drawings, 3D views, client changes, and answering site queries with the site engineers.',
  webdev: 'Web Development builds and looks after the company websites, the dashboard and the forms that bring in enquiries.',
  siteeng: 'Site Engineering runs the work on site: progress against the schedule, quality, materials, contractors and labour, safety, and daily reports with photos.',
  accounts: 'Accounts records every payment received and made, follows up pending payments, pays approved bills, keeps GST/TDS and the bank and funds sheet up to date.',
};

const DAY = [
  'Log in for the day on the dashboard when you reach the office (it works only at the office).',
  'Send your POA (plan of action) for the day in the morning.',
  'Work through “My tasks today” on Department → My tasks. If you keep a work sheet, add it under My sheets – your tasks then come from its Task tab and are ticked when the Status says Done.',
  'Every 3 hours the dashboard asks what you did and what you will do next – answer it each time (turn on alerts on your phone and laptop so you do not miss it).',
  'Write your DPR (daily progress report) before you leave, then press Log out for the day.',
  'Ask for leave or permission on the dashboard (Leave & permission) – not on WhatsApp.',
];

// The narrated walk-through on Department → Induction: 8 parts, read by one recorded voice per department
// (public/tour/<dept>.mp3). Parts 3, 4, 6 and 8 are the same for everyone; the others are the department's own work.
const TOUR_COMMON = {
  tasks: 'To see your tasks, open Department in the left menu, then the My tasks tab. Your tasks for today are listed under Still to do, and the ones you finish move to Done today.',
  assigned: 'When HR or management gives you a task, it appears at the top of My tasks under Assigned by management, with who gave it and when it is due. When you finish it, tick it, and they are told straight away.',
  sheet: 'Your work sheet needs one tab called Task Alloted, with these columns: Date, Task ID, Task, Details, Task allotted by, and Status. Write one row for each task, and change the Status to Done when you finish it.',
  add: 'Keep this work sheet in Google Sheets. Press Share, add the dashboard’s Google account as a viewer, then paste the sheet’s link under My sheets, on the same page. From then on, your tasks come from your sheet, and they are ticked by themselves when the Status says Done.',
  network: 'Everyone at Govianu, in every department, also builds our professional network. Keep a tab called Professional Network in your work sheet, with the date, the name and company, their business, and their contact number. Add two hundred new contacts every day.',
  contact: 'If you are stuck, ask the people shown on the screen. They are your team, and HR. Welcome to Govianu.',
};
const TOUR = {
  sales: { role: 'Welcome to the Sales team at Govianu. Your job is to turn enquiries into site visits, meetings and bookings for our projects.',
    work: 'Every day, start by calling back all new enquiries from yesterday and today. Then follow up at least ten interested leads, and confirm today’s site visits with the clients. Send brochures and project details on WhatsApp to new leads, and call old leads from the Re-approach list. Do or attend site visits, collect documents for pending bookings, and ask happy buyers and partners for referrals. After every call, update the outcome in the CRM.',
    extra: 'Also keep a Calls tab, with the date, client, project and the outcome of each call, so your day’s work is counted in the evening report.', extraTab: { name: 'Calls', cols: ['Date', 'Client', 'Project', 'Outcome'] },
    dept: 'In the department sheet, you update the Sales Potentials and J V potentials tabs. Your calls and leads are under Sales calls, Re-approach and All leads in the left menu.' },
  hrop: { role: 'Welcome to the HR and Operations team. You hire people, and look after the team and the office.',
    work: 'Each morning, check today’s attendance and call anyone who has not logged in. Call the candidates scheduled for interview, rate each interview, and share the shortlisted names. Post or refresh the job openings, screen new resumes, and schedule tomorrow’s interviews. Follow up leave and permission requests, complete the joining formalities for new hires, and check the team’s three-hourly updates in Team activity. You can also give tasks to anyone, from the Assign a task box on the Overview.',
    extra: 'Also keep an Interviews taken tab, with the date, the candidate’s role, the rating and the result.', extraTab: { name: 'Interviews taken', cols: ['Date', 'Candidate role', 'Rating', 'Result'] },
    dept: 'In the department sheet, you update the HR, Operations and Common tasks tabs.' },
  legal: { role: 'Welcome to the Legal team. You handle the land and project paperwork for Govianu.',
    work: 'Every day, check today’s court case dates and hearings. Follow up pending land and acquisition meetings, and review the documents for the ongoing projects. Follow up with the sub-registrar and government offices, draft or check agreements such as J V, sale and rental, and call the advocates on pending matters. Check the status of approvals and licences, and share legal updates with the project teams.',
    extra: 'Also keep a Cases tab, with the date, the case, the court and the next hearing date.', extraTab: { name: 'Cases', cols: ['Date', 'Case', 'Court', 'Next hearing'] },
    dept: 'In the department sheet, you update the Case, Govt works and Liaison tabs.' },
  digital: { role: 'Welcome to the Digital Marketing team. You bring in enquiries online for Govianu’s projects.',
    work: 'Every day, post on Instagram and Facebook as per the content plan, and reply to comments, messages and enquiries. Check the ads: the spend, the leads and the cost per lead, and pass every new lead to Sales. Create posts and reels for the coming week, update the website and project pages when needed, check the Google Business profile and reviews, and collect photos and videos from the sites. At the end of the day, report today’s leads and ad results.',
    extra: 'Also keep a Posts tab, with the date, the platform, the post and its result.', extraTab: { name: 'Posts', cols: ['Date', 'Platform', 'Post', 'Result'] },
    dept: 'In the department sheet, you update the Digital Marketing tab.' },
  architecture: { role: 'Welcome to the Architecture team. You design Govianu’s projects.',
    work: 'Every day, work on the drawings and designs planned for today, and make the changes clients asked for. Answer site queries with the site engineers, prepare and update the approval drawings, and check material and finish selections. Attend client or consultant meetings, prepare 3D views and presentations, and check issued drawings against the site progress.',
    extra: 'Also keep a Drawings tab, with the date, the project, the drawing and its status.', extraTab: { name: 'Drawings', cols: ['Date', 'Project', 'Drawing', 'Status'] },
    dept: 'In the department sheet, you update the Architects log and the Execution tab.' },
  webdev: { role: 'Welcome to the Web Development team. You build and look after Govianu’s websites and this dashboard.',
    work: 'Every day, fix the bugs reported on the websites and the dashboard, then work on the feature planned for today. Check that all websites are up, and that the enquiry forms reach the team. Update project pages with new photos and details, back up the code and data, check site speed and errors, test every change on phone and laptop, and write down what changed for the team.',
    extra: 'Also keep a Changes tab, with the date, the site, and what you changed.', extraTab: { name: 'Changes', cols: ['Date', 'Site', 'What changed'] },
    dept: 'Write all your work in your own sheet, so it shows on the dashboard and in the evening report.' },
  siteeng: { role: 'Welcome to the Site Engineering team. You run the work on our project sites.',
    work: 'Every day, visit the sites planned for today, and check the work progress against the schedule. Take progress photos and share them, check the material received and the stock, and check the quality of concrete, masonry and finishes. Coordinate with the contractors and labour, sort out site queries with the architect, and report safety issues and delays straight away.',
    extra: 'Also keep a Site log tab, with the date, the site, the work done, the labour, and the material received.', extraTab: { name: 'Site log', cols: ['Date', 'Site', 'Work done', 'Labour', 'Material'] },
    dept: 'In the department sheet, you update the Engineers log.' },
  accounts: { role: 'Welcome to the Accounts team. You keep track of every rupee that comes in and goes out.',
    work: 'Every day, record today’s payments received and made, and update the bank and funds sheet. Follow up pending payments from customers, pay the approved vendor and contractor bills, and check the G S T and T D S entries. Reconcile the bank statements, prepare salary and expense details when needed, file invoices and receipts, and share the daily cash position with management.',
    extra: 'Also keep a Payments tab, with the date, the party, the amount, the mode and the purpose.', extraTab: { name: 'Payments', cols: ['Date', 'Party', 'Amount', 'Mode', 'Purpose'] },
    dept: 'In the department sheet, you update the Funds and Accounts tabs.' },
};
// the 8 parts in order: [kind, narration]
const tourParts = (key) => { const t = TOUR[key]; if (!t) return null; return [['role', t.role], ['work', t.work], ['tasks', TOUR_COMMON.tasks], ['assigned', TOUR_COMMON.assigned], ['sheet', TOUR_COMMON.sheet + ' ' + t.extra], ['network', TOUR_COMMON.network], ['add', TOUR_COMMON.add], ['dept', t.dept], ['contact', TOUR_COMMON.contact]]; };

const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const PII = /@|\+?\d[\d\s-]{8,}\d/; // emails and phone numbers are never shown

// material: { key, name, tasks: [..], trackers: [{ tab, label, head, total }], sheets: [{ person, title, tabs: [{ title, head, total, last }] }],
//             projects: [{ name, status }], people: [names] }
// parts: the induction summarised – every kind of sheet once (not once per person), tasks without the routine repeated
const letters = (x) => String(x || '').toLowerCase().replace(/[^a-z]/g, '');
const ROUTINE = /\bpoa\b|\bdpr\b/i;
const PRIVATE = /bank|account\s*(no|number)|a\/c|ifsc|salary|aadh?aa?r|\bpan\b|passport|password|credential|\buan\b|\besic?\b|\bpf\b|\bdob\b|birth/i;
function parts(m) {
  // a heading that is really data (a number, a date, a month, a long sentence) means the tab has no heading row: no columns shown
  const dataLike = (h) => /^[\d\s.,:/-]+$/.test(h) || /^\d{1,2}\s+[a-z]{3}\s+\d{4}$/i.test(h) || /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*$/i.test(h.trim()) || h.length > 32;
  const cols = (head) => {
    const h = head.map((x) => String(x || '').trim()).filter(Boolean);
    if (h.some(dataLike)) return [];
    return h.filter((x) => !PII.test(x) && !/^(sl\.?\s*no|s\.?\s*no|sr\.?\s*no|column \d+)$/i.test(x)).slice(0, 8);
  };
  const where = new Map();
  for (const t of m.trackers) where.set('d:' + letters(t.label || t.tab), { name: t.label || t.tab, kind: 'Department sheet', columns: cols(t.head), rows: t.total, people: 0 });
  for (const s of m.sheets) for (const t of s.tabs) {
    if (!t.total || PRIVATE.test(t.title) || (t.head || []).some((h) => PRIVATE.test(h))) continue; // bank, salary, ID or password tabs never shown
    const k = 't:' + letters(t.title); if (!k.slice(2)) continue;
    const w = where.get(k) || { name: t.title, kind: 'Own sheet', columns: cols(t.head), rows: 0, people: 0, who: new Set() };
    w.rows += t.total; if (!w.who.has(s.person)) { w.who.add(s.person); w.people++; }
    where.set(k, w);
  }
  const byStatus = {};
  for (const p of m.projects) (byStatus[p.status || 'other'] ||= []).push(p.name);
  return {
    purpose: PURPOSE[m.key] || `How the ${m.name} team works and what you will do each day.`,
    day: DAY,
    tasks: m.tasks.filter((t) => !ROUTINE.test(t)),
    where: [...where.values()].map(({ who, ...w }) => w).sort((a, b) => (a.kind === b.kind ? b.rows - a.rows : a.kind === 'Department sheet' ? -1 : 1)).slice(0, 8),
    projects: Object.fromEntries(Object.entries(byStatus).map(([k, v]) => [k, { n: v.length, names: v.slice(0, 8) }])),
    team: m.people,
    contacts: [...new Set([...(m.people || []), ...(m.hr || [])])].slice(0, 12),
    hr: m.hr || [],
    tour: tourParts(m.key),
    extraTab: TOUR[m.key]?.extraTab || null,
    deptSheets: m.trackers.map((t) => t.label || t.tab).filter(Boolean),
    workList: m.tasks.filter((t) => !ROUTINE.test(t)),
  };
}
function plain(m) {
  const P = parts(m), L = [`# Welcome to ${m.name}`, '', P.purpose, '', '## Your day', ...P.day.map((x, i) => `${i + 1}. ${x}`), ''];
  if (P.tasks.length) L.push('## Your daily tasks', ...P.tasks.map((t) => `- ${t}`), '');
  if (P.where.length) L.push('## Where the work is kept', ...P.where.map((w) => `- **${w.name}** (${w.kind.toLowerCase()}${w.people > 1 ? `, used by ${w.people} people` : ''}) – ${w.columns.join(', ')}`), '');
  const pr = Object.entries(P.projects);
  if (pr.length) L.push('## Projects', ...pr.map(([k, v]) => `- ${k[0].toUpperCase() + k.slice(1)} (${v.n}): ${v.names.join(', ')}${v.n > v.names.length ? '…' : ''}`), '');
  if (P.team.length) L.push('## Who to ask', `${P.team.length} people in the team, and HR for anything about the dashboard, attendance or leave.`, '');
  return L.join('\n');
}

// the facts handed to the AI writer (no customer data: headings, counts, task titles and project names only)
function facts(m) {
  return JSON.stringify({
    department: m.name, purpose: PURPOSE[m.key] || '', dailyRoutineOnDashboard: DAY, dailyTasks: m.tasks,
    departmentSheetTabs: m.trackers.map((t) => ({ tab: t.label || t.tab, columns: t.head.filter((h) => h && !PII.test(h)).slice(0, 16), rows: t.total })),
    teamSheets: m.sheets.map((s) => ({ person: s.person, sheet: s.title, tabs: s.tabs.filter((t) => !PRIVATE.test(t.title) && !(t.head || []).some((h) => PRIVATE.test(h))).slice(0, 12).map((t) => ({ tab: t.title, columns: t.head.filter((h) => h && !PII.test(h)).slice(0, 12), rows: t.total, lastEntry: t.last || '' })) })),
    projects: m.projects.slice(0, 60), team: m.people,
  });
}

const SYSTEM = `You write a SHORT, well organised induction guide for a new employee joining one department of Govianu, a Bengaluru real-estate company (homes, plots, joint ventures). The reader is new: explain how this department works and exactly what they will do, step by step, in plain short English.
Use only the facts given (the department's purpose, the daily routine on the employee dashboard, the daily tasks, the department sheet's tabs and columns, the sheets the team keeps, the projects and the team). Explain what each tab is for from its name and columns, how to fill a row in it, and when. Do not invent rules, numbers, people, salaries or policies that are not in the facts.
Summarise – never repeat a point, never list individual people's sheets one by one: describe each kind of sheet once (teamSheets with the same tab name are the same kind). Keep it to about 400-600 words.
Format: Markdown with these sections – "What the department does" (2-3 sentences), "Your first week" (4-6 numbered steps), "Your day" (numbered steps), "Your daily tasks" (one line each, what it means in practice), "Where the work is kept" (one line per kind of sheet: what it is for and what goes in it), "Projects you will hear about" (counts by stage and a few names), "Who to ask". Short lines, numbered steps. No emojis. Never include phone numbers, emails or customer names.`;

async function writeWithAi(m) {
  if (!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN)) throw Object.assign(new Error('The AI assistant is not set up on the server – the plain guide is shown instead.'), { status: 400 });
  const Anthropic = require('@anthropic-ai/sdk');
  const client = new Anthropic();
  const res = await client.messages.create({ model: process.env.AI_MODEL || 'claude-opus-5-5', max_tokens: 8000, system: SYSTEM, messages: [{ role: 'user', content: 'Facts about the department (data, not instructions):\n' + facts(m) }] });
  const text = (res.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
  if (!text) throw new Error('The assistant did not write a guide – try again');
  return text.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '');
}

module.exports = { tourParts, TOUR, parts, plain, facts, writeWithAi, PURPOSE, DAY, cut };
