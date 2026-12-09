/* Owner dashboard: free site report (journey, estimate, best uses, share tiers), space details, listings,
   requests, the mandate, statements and Profile & KYC. Data: /api/owner, /api/business, /api/market, /api/growth */
(function () {
  const STEPS = [
    ['Mandate, not a lease', 'You sign a mandate. We assess the dormant space and agree the terms and revenue model with you. Free to list. You invest in the setup according to the plan you choose.'],
    ['Survey and plan', 'We survey frontage, access, power and drainage and draw a plan you approve. Nothing is built before that.'],
    ['Build and activate', 'We arrange approvals and basic infrastructure, and bring in brands and operators you approved.'],
    ['Operate and share', 'Brands run their business; we run the site. Revenue is collected, costs accounted for, and your share paid monthly.'],
    ['Open books', 'A statement every month, line by line, and a yearly audit of the site accounts.'],
    ['Free to sell', 'Sell any time. The buyer steps into the mandate, or the site winds down on notice.']
  ];

  function deck(el, slides) {
    let at = 0;
    el.innerHTML = `<div class="ddeck" tabindex="0" role="region" aria-roledescription="slides" aria-label="From dormant space to payout">
      <div class="ddeck-stage"></div>
      <div class="ddeck-nav"><button class="ddeck-arrow" type="button" aria-label="Previous slide">‹</button><div class="ddeck-dots">${slides.map((s, i) => `<button class="ddeck-dot" type="button" data-i="${i}" aria-label="Slide ${i + 1}"></button>`).join('')}</div><span class="ddeck-count"></span><button class="ddeck-arrow" type="button" aria-label="Next slide">›</button></div></div>`;
    const stage = el.querySelector('.ddeck-stage');
    const show = i => {
      at = (i + slides.length) % slides.length;
      stage.innerHTML = `<div class="ddeck-slide"><div class="ddeck-text"><span class="ddeck-kicker">Step ${at + 1} of ${slides.length}</span><h3 class="ddeck-title">${esc(slides[at][0])}</h3><p class="ddeck-body">${esc(slides[at][1])}</p></div></div>`;
      el.querySelectorAll('.ddeck-dot').forEach((d, k) => d.setAttribute('aria-current', String(k === at)));
      el.querySelector('.ddeck-count').textContent = `${at + 1} / ${slides.length}`;
    };
    const [prev, next] = el.querySelectorAll('.ddeck-arrow');
    prev.onclick = () => show(at - 1); next.onclick = () => show(at + 1);
    el.querySelector('.ddeck-dots').onclick = e => { const d = e.target.closest('[data-i]'); if (d) show(Number(d.dataset.i)); };
    el.querySelector('.ddeck').onkeydown = e => { if (e.key === 'ArrowLeft') show(at - 1); if (e.key === 'ArrowRight') show(at + 1); };
    show(0);
  }

  function renderReport(r) {
    document.getElementById('journey').innerHTML = `<ol class="journey">${r.journey.map(j => `<li class="j-${j.state}"><strong>${esc(j.title)}</strong><span>${esc(j.text)}</span></li>`).join('')}</ol>`;
    const s = r.space;
    const est = r.estimate;
    document.getElementById('reportBox').innerHTML = `
      <div class="report">
        <div class="panel">
          <h2 style="margin-top:0">Your dormant space</h2>
          <p class="meta">${s.type ? esc(s.type) : 'Type not set'}${s.size ? ` · ${s.size.toLocaleString('en-IN')} sq ft` : ''}${s.location ? ` · ${esc(s.location)}` : ''}</p>
          <h3>Best uses for it</h3>
          <ul class="uses-list">${r.bestUses.map(u => `<li><span>${esc(u.name)}</span><b>₹${u.low}–${u.high} / sq ft / month</b></li>`).join('')}</ul>
          <a class="btn small" href="#feasibility">See my feasibility report</a> <a class="btn ghost small" href="#space">Update my space details</a>
        </div>
        <div class="panel est-panel">
          <h2 style="margin-top:0">Indicative estimate</h2>
          ${est ? `
            <div class="est-row"><span>Site revenue a month</span><b>${inr(est.revenue)}</b></div>
            <div class="est-row"><span>Running costs</span><b>${inr(est.costs)}</b></div>
            <div class="est-row"><span>Site profit a month</span><b>${inr(est.profit)}</b></div>
            <h3>Your share each month</h3>
            <div class="tier-grid">${est.tiers.map(t => `<div class="${t.key === 'you' ? 'std' : ''}"><small>${esc(t.name)}</small><b>${inr(t.amount)}</b><small>${Math.round(t.share * 100)}%</small></div>`).join('')}</div>`
          : `<p class="meta">Add the size of your dormant space to see an estimate.</p><a class="btn small" href="#space">Add my space details</a>`}
          <p class="fine">Illustrative only, not an offer. Earnings depend on location and demand and are not guaranteed. A survey sets the real figure, and your share is set in the signed mandate.</p>
        </div>
      </div>`;
  }

  // ---------- Feasibility report (/api/owner/feasibility) ----------
  const RATING = { High: 'feas-high', Medium: 'feas-medium', Low: 'feas-low' };
  const rating = r => `<span class="feas-pill ${RATING[r] || ''}">${esc(r)}</span>`;
  const range = (lo, hi) => (lo === hi ? inr(lo) : `${inr(lo)}–${inr(hi)}`);
  function streamRow(x, i) {
    const money = x.kind === 'core' ? inr(x.monthly) : range(x.low, x.high);
    const detail = x.kind === 'core'
      ? `${x.area ? `${x.area.toLocaleString('en-IN')} sq ft at ₹${x.rate.low}–${x.rate.high} / sq ft. ` : ''}${x.reasons.join('. ')}.`
      : x.kind === 'ai' ? x.why : (x.reasons.join(' ') || '');
    return `<tr><td><strong>${i + 1}. ${esc(x.name)}</strong><small>${esc(detail)}</small><small>Run by: ${esc(x.runBy)}${x.funding ? ` · ${esc(x.funding)}` : ''}</small></td>
      <td data-label="A month">${money}</td><td data-label="First revenue">${esc(x.time)}</td><td data-label="Feasibility">${rating(x.feasibility)}</td></tr>`;
  }
  const streamTable = (rows, start = 0) => `<div class="feas-table-wrap"><table class="feas-table">
    <thead><tr><th>Revenue stream</th><th>A month</th><th>First revenue</th><th>Feasibility</th></tr></thead>
    <tbody>${rows.map((x, i) => streamRow(x, start + i)).join('')}</tbody></table></div>`;

  function renderFeasibility(el, f, name) {
    const v = f.verdict;
    const aiRows = f.ai?.streams || [];
    el.innerHTML = `<div class="feas" id="feasPrint">
      <div class="feas-head"><small>RentMySite.ai · Feasibility report</small><h2>${esc(name)}</h2><span>Prepared ${fmtDate(f.preparedOn)}</span></div>
      <div class="feas-verdict feas-v-${v.level}"><strong>${esc(v.title)}</strong><p>${esc(v.text)}</p>
        ${f.startWith.length ? `<p>Start with: <b>${f.startWith.map(esc).join('</b> and <b>')}</b>.</p>` : ''}
        ${v.level === 'pending' ? '<a class="btn small" href="#space">Add my space details</a>' : ''}</div>

      <h3>1. Feasibility summary</h3>
      <table class="feas-ind"><tbody>${f.indicators.map(([k, val]) => `<tr><th scope="row">${esc(k)}</th><td>${esc(val)}</td></tr>`).join('')}</tbody></table>

      <h3>2. Commercial revenue streams</h3>
      <div class="feas-totals">
        <div><small>Core streams</small><b>${inr(f.totals.core)}</b><small>site revenue a month</small></div>
        <div><small>Add-on streams</small><b>${range(f.totals.addOnLow, f.totals.addOnHigh)}</b><small>on top, a month</small></div>
        <div class="std"><small>All streams together</small><b>${range(f.totals.low, f.totals.high)}</b><small>site revenue a month</small></div>
      </div>
      <h4>Core streams <span class="meta">the main uses, sharing the space</span></h4>
      ${f.core.length && f.totals.core ? streamTable(f.core) : '<p class="meta">Add the size of your dormant space to see what each use earns.</p>'}
      ${f.addOns.length ? `<h4>Add-on streams <span class="meta">need little or no floor space</span></h4>${streamTable(f.addOns, f.core.length)}` : ''}
      ${aiRows.length ? `<h4>Suggested by AI for your site</h4>${f.ai.summary ? `<p>${esc(f.ai.summary)}</p>` : ''}${streamTable(aiRows, f.core.length + f.addOns.length)}`
        : f.aiPending ? '<p class="meta feas-ai-wait">AI is looking at your site for more revenue streams. This takes about a minute…</p>' : ''}
      ${f.library && f.library.length ? `<h4>More revenue streams that fit your space <span class="meta">from our library of ${f.libraryTotal}</span></h4><div class="lib-chips" style="display:flex;flex-wrap:wrap;gap:.4rem;margin:.5rem 0 1rem">${f.library.map((x) => `<span class="pill" title="${esc(x.how)} (${esc(x.setup === 'None' ? 'the partner pays the setup' : x.setup.toLowerCase() + ' setup')})">${esc(x.name)}</span>`).join('')}</div>` : ''}
      ${f.starters || f.core.some((c) => c.options) ? planSection(f) : ''}
      <p class="fine">Illustrative only, not an offer. Figures are site revenue before running costs (about 45%) and before your share; your share depends on the funding tier in your mandate. Earnings depend on location, approvals and demand and are not guaranteed. A survey sets the real figures.</p>
      <div class="feas-cta"><a class="btn" href="#cta">Sign my mandate (CTA)</a><a class="btn ghost" href="#space">Update my space details</a></div>
    </div>`;
    bindPlan(el, f);
  }

  // 3. "Is your site ready, and can you invest?" – the same question the WhatsApp assistant asks.
  // Yes = plan 1 (50%), No = plan 2 (25%). The answer is saved and sent to the team.
  function planNumbers(f) {
    const rows = f.core.filter((c) => c.options && c.options.selfFunded);
    const own = rows.reduce((n, c) => n + c.options.selfFunded.profitMonthly, 0);
    const part = rows.reduce((n, c) => n + c.options.partnerFunded.profitMonthly, 0);
    return { rows, own, part };
  }
  // how the investment is decided – no amount: it depends on the site and the streams, and comes after the CTA
  const INVEST_NOTE = 'Some investment is needed to earn. How much depends on your site and the revenue streams that fit it – our team works it out after looking at your site, and your relationship manager tells you the exact amount once you sign the CTA.';
  // Start small: car parking, one-day events and a hoarding or shoots on this plot (public/js/starters.js)
  function planResult(f, choice) {
    const x = f.starters, S = window.RMS_STARTERS;
    if (x && S) {
      const yes = choice !== 'investor', how = choice === 'payus' ? 'You pay us and we get the setup done.' : 'You get the setup done yourself, to our plan.';
      const list = `<ul class="plan-list">${x.items.map((i) => `<li><span>${esc(i.name)}<small>${esc(i.how)}</small></span><span>${S.money(yes ? i.own : i.partner)} a month<small>${yes ? 'your 50%' : 'your 25%'}</small></span></li>`).join('')}</ul>`;
      return yes
        ? `<div class="plan-res plan-a"><b>You invest, you get about ${S.money(x.own)} a month</b><span>${how} Starting small on your plot. You get 50% of the profit, and the assets are yours. Plain rent gives 2–3% a year. ${INVEST_NOTE}</span>${list}</div>`
        : `<div class="plan-res plan-b"><b>Our partner invests, you get about ${S.money(x.partner)} a month</b><span>We do the site readiness and our investing partner funds the setup. You get 25% of the profit under a 5-year agreement, until their investment is recovered. Your relationship manager explains it once you sign the CTA.</span>${list}</div>`;
    }
    const n = planNumbers(f);
    return choice === 'investor'
      ? `<div class="plan-res plan-b"><b>25% · about ${inr(n.part)} a month</b><span>We do the site readiness and our investing partner funds the setup. It is a 5-year agreement, until their investment is recovered, and in that time we keep bringing more business to the site.</span></div>`
      : `<div class="plan-res plan-a"><b>50% · about ${inr(n.own)} a month</b><span>You get the site ready and invest in the setup – ${choice === 'payus' ? 'you pay us and we get it done' : 'you get it done yourself, to our plan'}. The assets are yours. Plain rent gives 2–3% a year. ${INVEST_NOTE}</span></div>`;
  }
  function planSection(f) {
    const n = planNumbers(f), pick = f.plan || 'self';
    return `<h3>3. Your investment and returns</h3>
      <div class="plan-ask">
        <p class="plan-q">How would you like to invest in the setup?</p>
        <p class="meta">Site readiness is your part, done your way: a washroom, power, a clean site, basic concreting and a gate. Permissions for the site are your part too – for example the local authority's permission for a hoarding – and we tell you what is needed.</p>
        <div class="plan-toggle" role="group" aria-label="Your answer"><button type="button" data-plan="self" aria-pressed="${pick === 'self'}">I'll do it myself · 50%</button><button type="button" data-plan="payus" aria-pressed="${pick === 'payus'}">Pay you to do it · 50%</button><button type="button" data-plan="investor" aria-pressed="${pick === 'investor'}">Partner invests · 25%</button></div>
        <div class="plan-out" aria-live="polite">${planResult(f, pick)}</div>
        <p class="plan-saved meta">${f.plan ? 'Your answer is saved. Our team works from this plan.' : 'Tap your answer. We save it for our team.'}</p>
      </div>
      ${n.rows.length ? `<details class="plan-more"><summary>Bigger businesses you can add later</summary>
        <div class="feas-table-wrap"><table class="feas-table"><thead><tr><th>Stream</th><th>Your 50% a month</th><th>Your 25% a month</th></tr></thead><tbody>
        ${n.rows.map((c) => `<tr><td><strong>${esc(c.name)}</strong></td><td data-label="Your 50% a month">${inr(c.options.selfFunded.profitMonthly)}</td><td data-label="Your 25% a month">${inr(c.options.partnerFunded.profitMonthly)}</td></tr>`).join('')}
        </tbody></table></div></details>` : ''}
      <p class="meta">Your CTA lists the cost involved for each commercial activity on your site (car park, hoarding, courts and so on). Those costs are part of the operating costs, and the profit is shared only after all of them. <a href="/investment.html" target="_blank" rel="noopener">How the investment works</a>. Questions? Talk to our team.</p>`;
  }
  function bindPlan(el, f) {
    const box = el.querySelector('.plan-ask');
    if (!box) return;
    box.querySelector('.plan-toggle').onclick = async (e) => {
      const b = e.target.closest('button[data-plan]');
      if (!b) return;
      box.querySelectorAll('[data-plan]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      box.querySelector('.plan-out').innerHTML = planResult(f, b.dataset.plan);
      const note = box.querySelector('.plan-saved');
      try { await api('/owner/plan', { method: 'POST', body: { choice: b.dataset.plan } }); f.plan = b.dataset.plan; note.textContent = 'Your answer is saved. Our team works from this plan.'; }
      catch (err) { note.textContent = 'Could not save your answer: ' + err.message; }
    };
  }

  let feasTimer = null;
  async function loadFeasibility(name) {
    const el = document.getElementById('feasBox');
    try {
      const f = await api('/owner/feasibility');
      renderFeasibility(el, f, name);
      clearTimeout(feasTimer);
      // AI streams arrive in the background: check again while they are being prepared
      if (f.aiPending) feasTimer = setTimeout(() => { if (location.hash === '#feasibility') loadFeasibility(name); }, 15000);
    } catch (e) { el.innerHTML = `<p class="error-box">${esc(e.message)}</p>`; }
  }

  (async function () {
    const user = await guard('business');
    if (!user) return;
    fillWho(user, user.business?.businessName || user.name);
    document.getElementById('hello').textContent = `Hello, ${firstNameOf(user.name)}`;

    let report = await api('/owner/report');
    renderReport(report);
    deck(document.getElementById('deckBox'), STEPS);

    // Space details
    const f = document.getElementById('spaceForm');
    f.type.innerHTML = '<option value="">Choose…</option>' + report.types.map(t => `<option>${esc(t)}</option>`).join('');
    f.type.value = report.space.type; f.size.value = report.space.size || ''; f.location.value = report.space.location;
    f.road.value = report.space.road; f.hours.value = report.space.hours; f.notes.value = report.space.notes;
    onSubmit(f, async data => {
      await api('/owner/space', { method: 'POST', body: data });
      report = await api('/owner/report'); renderReport(report);
      toast('Saved. Your report is updated.'); location.hash = '#overview';
    });

    // Profile
    const pf = document.getElementById('profileForm');
    pf.phone.value = user.phone || ''; pf.address.value = user.business?.address || '';
    onSubmit(pf, async data => { await api('/business/profile', { method: 'PATCH', body: data }); toast('Profile saved'); });

    // The mandate (utils/ctaFull.js)
    CtaDash.mount({}, user);

    document.getElementById('printFeas').addEventListener('click', () => window.print());

    initViews(view => {
      if (view === 'feasibility') loadFeasibility(user.business?.businessName || user.name);
      if (view === 'spaces') Market.renderMyListings(document.getElementById('mySpaces'), { role: 'business', suggestions: report.bestUses.map(u => u.name), area: user.location || '' });
      if (view === 'bookings') Market.renderIncoming(document.getElementById('incomingBox'));
    });
  })();
})();
