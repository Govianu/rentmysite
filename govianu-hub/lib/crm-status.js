// Present Status from what was written in Feedback, in the team's own words (INTERESTED, NOT INTERESTED, RNR, JV, FOLLOW UP).
// '' when the text does not say. Follows how the Sales team fills it in the Enquiry tab.
const has = (re) => (s) => re.test(s);
const NO = has(/\bnot\s+(really\s+|much\s+)?int[er]{1,3}e?s?t|\bnot int\b|no\s+(property\s+|such\s+|immediate\s+|current\s+|confirmed\s+|any\s+)*requirements?|(not|n't|no longer)\s+(have|having)\s+any\s+(property\s+)?requirement|\bnot\s+(currently\s+)?(looking|planning|searching|buying)\b(?!\s+for\s+(a\s+)?(site visit|rent))|\b(by|made by)\s+mistake|\bwrong\s+(no|number)\b|already\s+(bought|purchased|booked|finali[sz]ed)\b|\bdrop(ped)?\s+the\s+plan|did\s*n[o']?t\s+call|have\s+not\s+called|do\s*n[o']?t\s+call|\bbot call|just\s*dial|promotional|not\s+(shown?|showed)\s+(any\s+)?interest|loan|insurance|interview|\bjob\b|\bvendor\b/i);
const RENT = has(/\b(rent|rental|rented|lease|pg|service apartment)\b/i), BUY = has(/\b(buy|purchase|invest)/i);
const ELSEWHERE = has(/only\s+(want|look|need)|particularly\s+look|specifically\s+look|looking\s+only|only\s+in\b|budget\s+(is\s+)?(very\s+)?(less|low)|(price|cost|budget)\s+(is\s+)?(too|very)\s+high|out\s+of\s+(his|her|their)?\s*budget/i);
const JV = has(/\bj\.?\s?v\b|joint\s+venture|land\s*(owner|lord)|(have|has)\s+(a\s+)?(land|site|property)\s+(for|to)\s+(sale|sell)/i);
const RNR = has(/\brnr\b|\bspam\b|no\s+incoming|n[o']t\s+talk|^\s*nr\b|ring\s+no\s+response|no\s+response|not\s+(respond|receiv|answer|pick|reach|connect)|did\s*n[o']?t\s+(pick|answer|respond|receive|attend)|\bun(answered|reachable)\b|switch(ed)?\s*off|not\s+lift|number\s+(does|is)\s*(not|n't)\s*(exist|valid)|does\s*n[o']?t\s+exist|invalid|voice\s*mail|disconnect|out\s+of\s+(network|coverage|service)|did\s*n[o']?t\s+speak|didint\s+answer|call\s+not\s+(connected|picked)/i);
const YES = has(/\binterested\b|\binterest(ed)?\s+in\b|show(n|ed)?\s+(an?\s+)?int[er]+est|expressed\s+(an?\s+)?interest|sown\s+interest|(told|asked|ask(s|ing)?|requested|wants?)\s+(me\s+|us\s+)?(to\s+|for\s+)?(the\s+)?(send|share[d]?|more|project|details|floor|location)|asked\s+(for\s+)?details|want(s)?\s+to\s+(visit|see|buy)/i);
const LATER = has(/\bcall\s*back\b|call\s+(me\s+|him\s+|her\s+|again\s+)?(after|later|next|on|tomorrow|tommorow|in the)|follow\s*-?\s*up|\bbusy\b|\bwaiting\b|in\s+a\s+meeting|will\s+(let|call|check|confirm|visit|come|see|try|get back|update|discuss|think)|next\s+(week|month)|after\s+(some\s*time|\d|a\s+week|one)|\bhold\b|postpone|details?\s+(are\s+|is\s+|has\s+been\s+|were\s+)?(also\s+)?(shared|sent|send)|shared\s+(the\s+)?(\w+\s+)?details|need\s+to\s+check|already\s+(in\s+contact|called|taken|action)|enquir\w*\s+(about|for)|looking\s+for|explain\w*|site\s*visit|\btomm?orr?ow\b/i);

function statusOf(text) {
  const raw = String(text || '').replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  // a line the calls wrote: only what is certain, or the note that was typed for it
  if (/^Missed call \d/.test(raw)) return '';
  if (/^(Called|Client called) (\d|–)/.test(raw)) return statusOf((raw.match(/Note: (.*)$/) || [])[1]);
  if (/^RNR – called/.test(raw)) return 'RNR';
  const whole = raw.toUpperCase().replace(/[^A-Z ]/g, '').trim();
  if (['INTERESTED', 'NOT INTERESTED', 'RNR', 'JV', 'FOLLOW UP'].includes(whole)) return whole;
  if (whole === 'REA') return 'JV';
  const elseYes = /interested\s+in\s+(another|other|the other)\s+project/i.test(raw) && !/not\s+interested\s+in\s+(any\s+)?(another|other)/i.test(raw);
  if (/\bspam\b|does\s*n[o']?t\s+exist|does not exist/i.test(raw)) return 'RNR';
  if (NO(raw) && !elseYes) return 'NOT INTERESTED';
  if (JV(raw)) return 'JV';
  if (RNR(raw)) return 'RNR';
  if (RENT(raw) && !BUY(raw)) return 'NOT INTERESTED';
  if (ELSEWHERE(raw) && !YES(raw)) return LATER(raw) ? 'FOLLOW UP' : 'NOT INTERESTED';
  if (YES(raw)) return 'INTERESTED';
  return LATER(raw) ? 'FOLLOW UP' : '';
}
module.exports = { statusOf };
