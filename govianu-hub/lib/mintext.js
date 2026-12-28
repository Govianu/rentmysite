// Minutes as text: under an hour "45 min", from an hour up "4 hrs 11 min" / "1 hr" (used for late, early, overrun and wait times)
function minText(min) {
  min = Math.max(0, Math.round(Number(min) || 0));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  return `${h} ${h === 1 ? 'hr' : 'hrs'}${m ? ` ${m} min` : ''}`;
}
module.exports = { minText };
