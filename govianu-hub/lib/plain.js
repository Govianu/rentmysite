// No emojis in anything we send on WhatsApp (templates, AI replies, what the team types, alerts to the team).
// Joiners are only taken out next to an emoji: Kannada, Malayalam and other scripts need them. ©, ® and ™ stay.
const ONE = '(?:(?![©®™])\\p{Extended_Pictographic}|\\p{Regional_Indicator}|[\\u{1F3FB}-\\u{1F3FF}])';
const RUN = `${ONE}(?:[\\uFE0F\\u200D\\u20E3\\u{E0020}-\\u{E007F}]|${ONE})*`;
const HAS = new RegExp(`${ONE}|\\u20E3`, 'u');
const LINE = new RegExp(`(^|\\n)[ \\t]*(?:${RUN}[ \\t]*)+`, 'gu'), MID = new RegExp(`(?:[ \\t]*${RUN})+`, 'gu');
const hasEmoji = (s) => HAS.test(String(s ?? ''));
function plain(s) {
  if (typeof s !== 'string' || !hasEmoji(s)) return s;
  return s.replace(/️?⃣/g, '').replace(LINE, '$1').replace(MID, '').replace(/[ \t]+$/gm, '').trim();
}
// every text inside a message, not its ids, links or template name
const KEEP = new Set(['link', 'media_url', 'template_name', 'language', 'type', 'interactive_type', 'id', 'mime_type', 'filename']);
const plainAll = (v, k) => (KEEP.has(k) ? v : typeof v === 'string' ? plain(v) : Array.isArray(v) ? v.map((x) => plainAll(x)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([a, b]) => [a, plainAll(b, a)])) : v);
module.exports = { plain, plainAll, hasEmoji };
