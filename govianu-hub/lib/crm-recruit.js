// Recruitment forms: three forms every candidate fills before they can be selected.
//   1. Interview & Background Knowledge  – who they are, education, work, salary, what they know
//   2. Department-wise Self-Assessment   – rate their own skills for the department they apply to (1–5) + a few questions
//   3. Professional Networking Assessment – who they know in the industry and how they would use it
// Candidates fill them on their phone: from the Careers page on govianu.com (open link, per department) or from the
// personal link HR sends from Interviews. Answers are kept on the candidate (db.interviews[].forms).
// The questions are samples to start with – HR / the admin improve them from the candidates' and the team's feedback.
const crypto = require('crypto');

const FORM_KEYS = ['background', 'self', 'network'];
const FORM_NAME = { background: 'Interview & Background Knowledge', self: 'Department-wise Self-Assessment', network: 'Professional Networking Assessment' };
const FORM_SHORT = { background: 'Background', self: 'Self-assessment', network: 'Networking' };

// departments candidates can apply to (keys match the dashboard's departments) – plus "other"
const DEPTS = [
  ['sales', 'Sales'], ['architecture', 'Architecture'], ['siteeng', 'Site Engineer'], ['hrop', 'HR & Operations'], ['legal', 'Legal'],
  ['digital', 'Digital Marketing'], ['webdev', 'Web Development'], ['accounts', 'Accounts'], ['other', 'Other / not sure'],
];
const DEPT_NAME = Object.fromEntries(DEPTS);
const deptKey = (v) => { const s = String(v || '').trim().toLowerCase(); if (DEPT_NAME[s]) return s; const hit = DEPTS.find(([, n]) => n.toLowerCase() === s || s.includes(n.toLowerCase().split(' ')[0])); return hit ? hit[0] : ''; };

// q: { id, t: text|long|tel|email|select|radio|checks|scale, q: question, req, opts, ph, sec: section heading }
const BACKGROUND = [
  { sec: 'About you', id: 'name', t: 'text', q: 'Full name', req: true },
  { id: 'phone', t: 'tel', q: 'Mobile number (WhatsApp)', req: true, ph: '10-digit number' },
  { id: 'email', t: 'email', q: 'Email' },
  { id: 'area', t: 'text', q: 'Where do you live? (area, city)', ph: 'e.g. Yelahanka, Bengaluru' },
  { id: 'dept', t: 'select', q: 'Which department are you applying to?', req: true, opts: DEPTS.map((d) => d[1]) },
  { id: 'role', t: 'text', q: 'Which position?', ph: 'e.g. Sales Executive, Junior Architect, Intern' },
  { sec: 'Education and work', id: 'edu', t: 'select', q: 'Highest education', req: true, opts: ['10th / PUC', 'Diploma / ITI', 'Graduate', 'Post-graduate', 'Other'] },
  { id: 'eduDetail', t: 'text', q: 'Degree, college and year', ph: 'e.g. B.Arch, RV College, 2024' },
  { id: 'current', t: 'radio', q: 'Right now you are', req: true, opts: ['Working', 'Not working', 'Fresher / student'] },
  { id: 'company', t: 'text', q: 'Current or last company and your role' },
  { id: 'exp', t: 'text', q: 'Total work experience', req: true, ph: 'e.g. 3 years, or Fresher' },
  { id: 'prevSal', t: 'text', q: 'Current / last salary (per month)', ph: 'e.g. 25,000' },
  { id: 'expSal', t: 'text', q: 'Expected salary (per month)', req: true, ph: 'e.g. 30,000' },
  { id: 'canJoin', t: 'text', q: 'When can you join?', req: true, ph: 'e.g. Immediately, 15 days' },
  { id: 'wheeler', t: 'radio', q: 'Do you have a 2-wheeler with a licence?', opts: ['Yes', 'No'] },
  { id: 'langs', t: 'checks', q: 'Languages you speak', opts: ['Kannada', 'English', 'Hindi', 'Tamil', 'Telugu', 'Malayalam', 'Other'] },
  { id: 'reason', t: 'long', q: 'Why do you want to change your job (or why this job)?' },
  { sec: 'Background knowledge', id: 'knowGov', t: 'long', q: 'What do you know about Govianu? (what we do, our projects)', req: true },
  { id: 'lastWork', t: 'long', q: 'The most important work you did in your last job or studies – what was it and what was your part?', req: true },
  { id: 'industry', t: 'long', q: 'What do you know about real estate and construction in Bengaluru today?' },
  { id: 'rera', t: 'long', q: 'What is RERA and why does it matter to people buying a home?' },
  { id: 'jv', t: 'long', q: 'What is a joint development (JV) between a landowner and a builder?' },
  { sec: 'About yourself', id: 'strength', t: 'long', q: 'Your three biggest strengths' },
  { id: 'improve', t: 'long', q: 'One thing you want to get better at' },
];

// Form 2: the skills to rate (1 = beginner … 5 = expert) and a few questions, per department
const SELF = {
  sales: { skills: ['Cold calling new leads', 'Explaining a project and its price clearly', 'Handling objections ("too costly", "will think")', 'Taking customers on site visits', 'Closing a booking', 'Following up on WhatsApp and calls', 'Using a CRM or Excel for leads'],
    qs: [{ id: 'calls', t: 'select', q: 'How many calls a day are you comfortable making?', req: true, opts: ['Fewer than 30', '30 – 60', '60 – 100', 'More than 100'] },
      { id: 'deal', t: 'long', q: 'The biggest sale you closed – what was it and how did you close it?', req: true },
      { id: 'price', t: 'long', q: 'A customer says “the price is too high”. What do you say?' }] },
  architecture: { skills: ['AutoCAD', 'Revit / BIM', 'SketchUp / 3D modelling', 'Rendering (Lumion, V-Ray, Enscape)', 'Working drawings and details', 'Bye-laws and approvals (BBMP / BDA / BMRDA)', 'Interior design'],
    qs: [{ id: 'projects', t: 'long', q: 'Projects you worked on (type, size, your part). Add a portfolio link if you have one.', req: true },
      { id: 'plan', t: 'long', q: 'How would you plan a G+3 residential building on a 30×40 site?' }] },
  siteeng: { skills: ['Reading structural and architectural drawings', 'Quantity estimation / BOQ', 'Site supervision and quality checks', 'Managing labour and contractors', 'Measurements and billing', 'Safety on site', 'AutoCAD / MS Project / Excel'],
    qs: [{ id: 'site', t: 'long', q: 'The biggest site you handled (type, floors, team size, your role)', req: true },
      { id: 'late', t: 'long', q: 'The concrete is late and the slab is planned for today. What do you do?' }] },
  hrop: { skills: ['Finding and screening candidates', 'Attendance and payroll', 'Onboarding new joiners', 'PF / ESI and labour rules', 'Office administration', 'Excel / Google Sheets', 'Vendor management'],
    qs: [{ id: 'hire', t: 'long', q: 'We need 5 sales people in 2 weeks. How do you find good candidates fast?', req: true },
      { id: 'late', t: 'long', q: 'An employee comes late every day. What do you do?' }] },
  legal: { skills: ['Title verification of property', 'Drafting sale / JV agreements', 'RERA compliance', 'Registration and stamp duty', 'Court cases and follow-ups', 'Approvals and liaison (BBMP / BDA / BMRDA)', 'Legal research'],
    qs: [{ id: 'docs', t: 'long', q: 'Which documents do you check before buying a site in Bengaluru?', req: true },
      { id: 'matter', t: 'long', q: 'A legal matter you handled from start to end – what happened?' }] },
  digital: { skills: ['Social media posts (Instagram / Facebook)', 'Meta and Google ads', 'SEO', 'Design (Canva / Photoshop)', 'Video editing and Reels', 'Content writing', 'Reading analytics and reports'],
    qs: [{ id: 'links', t: 'long', q: 'Links to your work (posts, ads, pages, reels)', req: true },
      { id: 'leads', t: 'long', q: 'How would you get 100 real-estate leads a month with ads? Roughly what budget?' }] },
  webdev: { skills: ['HTML / CSS', 'JavaScript', 'React or another framework', 'Node.js / backend', 'Databases (SQL / MongoDB)', 'WordPress', 'Git and putting sites live'],
    qs: [{ id: 'links', t: 'long', q: 'Links to websites you built or your GitHub', req: true },
      { id: 'fast', t: 'long', q: 'A website is slow. How do you find out why and make it fast?' }] },
  accounts: { skills: ['Tally / Zoho Books', 'GST returns', 'TDS', 'Bank reconciliation', 'Payables and receivables', 'MIS reports in Excel', 'Payroll accounting'],
    qs: [{ id: 'gst', t: 'long', q: 'What is the difference between GST input and output tax?', req: true },
      { id: 'close', t: 'long', q: 'Describe how you close the books at month end.' }] },
  other: { skills: ['Communication', 'Working in a team', 'MS Office / Google Workspace', 'Solving problems', 'Managing time', 'Learning new things fast'],
    qs: [{ id: 'enjoy', t: 'long', q: 'What kind of work do you enjoy most?', req: true },
      { id: 'future', t: 'long', q: 'Where do you see yourself in 3 years?' }] },
};
const selfQs = (dept) => {
  const d = SELF[dept] || SELF.other;
  return [
    ...d.skills.map((s, i) => ({ sec: i ? undefined : `Rate yourself – ${DEPT_NAME[dept] || 'your work'} (1 = beginner, 5 = expert)`, id: 's' + (i + 1), t: 'scale', q: s, req: true })),
    ...d.qs.map((q, i) => ({ ...q, sec: i ? undefined : 'A few questions' })),
    { sec: 'Overall', id: 'ready', t: 'scale', q: 'Overall, how ready are you for this role?', req: true },
    { id: 'train', t: 'long', q: 'Which skill would you like Govianu to train you in?' },
  ];
};

const NETWORK = [
  { sec: 'Your network', id: 'size', t: 'select', q: 'How many working professionals in real estate, construction or your field do you know personally?', req: true, opts: ['Fewer than 20', '20 – 50', '50 – 200', '200 – 500', 'More than 500'] },
  { id: 'types', t: 'checks', q: 'Whom do you know? (tick all)', opts: ['Builders / developers', 'Landowners', 'Contractors', 'Labour teams', 'Material suppliers', 'Architects / engineers', 'Brokers / channel partners', 'Banks / loan agents', 'Government offices (BBMP, BDA, sub-registrar)', 'Corporate HR / admin', 'Investors / HNIs', 'Hotel / restaurant owners'] },
  { id: 'top3', t: 'long', q: 'Three professional contacts you could introduce to us (name, company or work, how you know them)', req: true },
  { id: 'brought', t: 'long', q: 'Have you ever brought customers, leads or business to an employer? Give an example.' },
  { id: 'groups', t: 'long', q: 'Associations, groups or communities you are active in (e.g. builders’ associations, LinkedIn or WhatsApp groups)' },
  { id: 'linkedin', t: 'text', q: 'LinkedIn profile link', ph: 'https://linkedin.com/in/…' },
  { sec: 'Using your network', id: 'reach', t: 'radio', q: 'Would you reach out to your network for Govianu projects?', req: true, opts: ['Yes, happy to', 'Maybe, after I join', 'No'] },
  { id: 'netScale', t: 'scale', q: 'Rate your networking skills', req: true },
  { id: 'refs', t: 'long', q: 'Two references we can call (name, how you know them, phone)' },
];

const questions = (form, dept) => (form === 'background' ? BACKGROUND : form === 'self' ? selfQs(dept || 'other') : form === 'network' ? NETWORK : null);
const defs = (dept) => FORM_KEYS.map((k) => ({ key: k, name: FORM_NAME[k], qs: questions(k, dept) }));

const clean = (v, n) => String(v == null ? '' : v).replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').trim().slice(0, n);
const digits = (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length === 10 ? '91' + d : d.length === 12 && d.startsWith('91') ? d : ''; };

// the answers as sent → only known questions, cleaned; throws with the first missing required one
function check(form, dept, body) {
  const qs = questions(form, dept);
  if (!qs) throw Object.assign(new Error('Unknown form'), { status: 400 });
  const a = body && typeof body === 'object' ? body : {}, out = {};
  for (const q of qs) {
    let v = a[q.id];
    if (q.t === 'checks') v = (Array.isArray(v) ? v : v ? [v] : []).map((x) => clean(x, 80)).filter((x) => q.opts.includes(x));
    else if (q.t === 'scale') { const n = Math.round(Number(v)); v = n >= 1 && n <= 5 ? n : 0; }
    else if (q.t === 'select' || q.t === 'radio') v = q.opts.includes(clean(v, 120)) ? clean(v, 120) : '';
    else if (q.t === 'tel') { v = clean(v, 20); if (v && !digits(v)) throw Object.assign(new Error('Write a 10-digit mobile number'), { status: 400 }); }
    else if (q.t === 'email') { v = clean(v, 120); if (v && !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(v)) throw Object.assign(new Error('That email does not look right'), { status: 400 }); }
    else v = clean(v, q.t === 'long' ? 2000 : 200);
    const empty = Array.isArray(v) ? !v.length : !v;
    if (q.req && empty) throw Object.assign(new Error(`Please answer: ${q.q}`), { status: 400, field: q.id });
    if (!empty) out[q.id] = v;
  }
  return out;
}

// Form 1 fills the candidate's card (the same fields HR types in): only what is empty, unless it came from the website
function cardFields(ans, overwrite) {
  const m = { name: ans.name, phone: digits(ans.phone), email: ans.email, role: ans.role, dept: deptKey(ans.dept) ? DEPT_NAME[deptKey(ans.dept)] : '', current: ans.current, canJoin: ans.canJoin, exp: ans.exp,
    prevSal: ans.prevSal, expSal: ans.expSal, langs: (ans.langs || []).join(', '), reason: ans.reason, wheeler: ans.wheeler === 'Yes' ? 'yes' : ans.wheeler === 'No' ? 'no' : '' };
  return (x) => { for (const [k, v] of Object.entries(m)) if (v && (overwrite || !x[k])) x[k] = String(v).slice(0, 160); };
}

const token = () => crypto.randomBytes(12).toString('base64url');
const done = (x) => Object.fromEntries(FORM_KEYS.map((k) => [k, x.forms?.[k]?.at || 0]));
const allDone = (x) => FORM_KEYS.every((k) => x.forms?.[k]?.at);
const missing = (x) => FORM_KEYS.filter((k) => !x.forms?.[k]?.at).map((k) => FORM_SHORT[k]);
// the department a candidate's Form 2 is for
// no department chosen yet: a guess from the position ("Accounts Executive" → accounts, "Sales Executive" → sales)
const ROLE_DEPT = [
  ['sales', /\bsales\b|business\s*develop|\bbd[em]\b|tele\s*-?\s*call|pre-?\s*sales|relationship\s*manager|channel\s*partner|leasing|real\s*estate\s*(agent|advisor|consultant)/i],
  ['legal', /legal|advocate|lawyer|paralegal|\blaw\b/i],
  ['accounts', /account|financ|tally|\bgst\b|audit|billing|cashier|book\s*-?\s*keep|\bca\b|chartered/i],
  ['webdev', /developer|web\s*(dev|design)|software|full\s*-?\s*stack|front\s*-?\s*end|back\s*-?\s*end|programmer|coder/i],
  ['digital', /digital|social\s*media|\bseo\b|content|graphic|video\s*edit|marketing|copywrit/i],
  ['siteeng', /site\s*eng|civil|supervisor|quantity\s*survey|\bqs\b|project\s*eng|foreman|surveyor/i],
  ['architecture', /architect|interior|draughts|drafts|autocad|3d\s*visual|landscape/i],
  ['hrop', /\bhr\b|human\s*resource|recruit|talent|admin|operations|front\s*office|reception|office\s*(assistant|executive|manager)/i],
];
const roleDept = (v) => { const s = String(v || ''); const hit = s && ROLE_DEPT.find(([, re]) => re.test(s)); return hit ? hit[0] : ''; };
const candDept = (x) => x.forms?.self?.dept || deptKey(x.forms?.background?.answers?.dept) || deptKey(x.dept) || roleDept(x.forms?.background?.answers?.role) || roleDept(x.role) || 'other';

// the answers to read: [{ form, name, at, rows: [{ sec, q, a }] }]
function answers(x) {
  return FORM_KEYS.filter((k) => x.forms?.[k]).map((k) => {
    const f = x.forms[k], qs = questions(k, f.dept || candDept(x));
    return { form: k, name: FORM_NAME[k], at: f.at, rows: qs.filter((q) => f.answers[q.id] != null).map((q) => ({ sec: q.sec || '', q: q.q, a: Array.isArray(f.answers[q.id]) ? f.answers[q.id].join(', ') : q.t === 'scale' ? `${f.answers[q.id]} / 5` : String(f.answers[q.id]) })) };
  });
}
// the average of the 1–5 self ratings (Form 2) and the networking score – shown on the card
function scores(x) {
  const s = x.forms?.self?.answers, n = x.forms?.network?.answers;
  const vals = s ? Object.entries(s).filter(([k]) => /^s\d+$/.test(k)).map(([, v]) => v) : [];
  return { self: vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : 0, network: n?.netScale || 0 };
}

// the WhatsApp to the HR person when a candidate has filled all 3 forms: the main answers, then where to read the rest
function summaryText(x, link) {
  const b = x.forms?.background?.answers || {}, sc = scores(x), net = x.forms?.network?.answers || {};
  const L = [`Forms filled: ${x.name || b.name || 'A candidate'} has filled all 3 Govianu forms.`, `Applying for: ${[b.role, DEPT_NAME[candDept(x)]].filter(Boolean).join(' – ') || '-'}`];
  const add = (k, v) => { if (v) L.push(`${k}: ${String(v).replace(/\s+/g, ' ').slice(0, 160)}`); };
  add('Mobile', x.phone ? '+' + x.phone : b.phone); add('Experience', b.exp); add('Education', [b.edu, b.eduDetail].filter(Boolean).join(', ')); add('Expected salary', b.expSal); add('Can join', b.canJoin);
  add('Self-assessment', sc.self ? sc.self + ' / 5 average' : ''); add('Networking', [sc.network ? sc.network + ' / 5' : '', net.size ? net.size + ' contacts' : '', net.reach].filter(Boolean).join(', '));
  add('About Govianu', b.knowGov);
  L.push('', `All the answers: Interviews on the dashboard – ${link}`);
  return L.join('\n');
}

module.exports = { roleDept, summaryText, FORM_KEYS, FORM_NAME, FORM_SHORT, DEPTS, DEPT_NAME, deptKey, questions, defs, check, cardFields, token, done, allDone, missing, candDept, answers, scores, digits };
