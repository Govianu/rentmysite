// Team dashboard → Approvals: every plot owners uploaded from their dashboard, with that owner's KYC beside it, so the
// plot and the KYC are approved together; plus KYC waiting from people without a plot. Approving a plot publishes it
// (shown to space seekers on /find and the buyer dashboard); reject with a reason, or take down.
(function () {
  let status = 'pending_review';
  let data = null;
  const LABEL = { pending_review: 'To approve', live: 'Published', rejected: 'Rejected', removed: 'Taken down' };
  const box = () => document.getElementById('plotsAdmin');
  const w = () => (data && data.format && data.format.words) || { noun: 'plot', Noun: 'Plot', seekers: 'people looking for space' };

  function kycDocs(userId, k) {
    return ['aadhaar', 'pan', 'bank', 'legal'].filter((d) => !['bank', 'legal'].includes(d) || (k.docs && k.docs[d]) || (d === 'legal' && k.legalNeeded)).map((d) => k.docs && k.docs[d]
      ? `<a class="btn ghost small" href="/api/kyc/docs/${d}?user=${esc(userId)}" target="_blank" rel="noopener">🪪 ${esc((k.docLabels && k.docLabels[d]) || d)}</a>`
      : `<span class="meta">${esc((k.docLabels && k.docLabels[d]) || d)}: missing</span>`).join(' ');
  }
  function kycBlock(k) {
    if (!k) return `<div class="pa-kyc"><strong>KYC:</strong> <span class="meta">This ${w().noun} was uploaded without an account (older upload), so there is no KYC.</span></div>`;
    const state = k.idVerifiedAt ? '<span class="pill approved">Aadhaar &amp; PAN verified</span>' : k.idComplete ? '<span class="pill pending">Aadhaar &amp; PAN done – check them</span>' : `<span class="pill rejected">Missing: ${esc(k.idMissing.join(', '))}</span>`;
    return `<div class="pa-kyc ${k.idVerifiedAt ? 'ok' : ''}"><strong>Owner KYC</strong> ${state}
      <div class="pa-cols" style="margin-top:.4rem"><div><b>Aadhaar:</b> ${esc(k.aadhaar || '—')}</div><div><b>PAN:</b> ${esc(k.pan || '—')}</div>
        <div><b>Bank:</b> ${esc([k.accountName, k.bankName, k.accountNumber, k.ifsc].filter(Boolean).join(' · ') || 'asked later, when there is a customer')}</div></div>
      <div class="pa-docs">${kycDocs(k.userId, k)}</div></div>`;
  }

  function item(p) {
    const row = (k, v) => (v ? `<div><b>${esc(k)}:</b> ${esc(v)}</div>` : '');
    const actions = {
      pending_review: `${p.kyc && p.kyc.idComplete && !p.kyc.idVerifiedAt ? `<button class="btn small" data-act="approve" data-kyc="1">✓ Approve ${w().noun} &amp; verify Aadhaar/PAN</button>` : `<button class="btn small" data-act="approve">✓ Approve &amp; publish${p.kyc && !p.kyc.idComplete ? ' (Aadhaar/PAN still missing)' : ''}</button>`}<button class="btn ghost small" data-act="edit">Edit details</button><button class="btn warn small" data-act="reject">Reject</button>`,
      live: '<button class="btn ghost small" data-act="edit">Edit details</button><button class="btn warn small" data-act="remove">Take down</button>',
      rejected: '<button class="btn small" data-act="approve">Approve &amp; publish</button><button class="btn ghost small" data-act="edit">Edit details</button>',
      removed: '<button class="btn small" data-act="approve">Publish again</button>',
    }[p.status];
    return `<article class="pa-item" data-id="${esc(p.id)}">
      <div class="pa-photos">${p.photos.map((src) => `<a href="${esc(src)}" target="_blank" rel="noopener"><img src="${esc(src)}" alt="" loading="lazy"></a>`).join('') || '<span class="meta">No photos</span>'}</div>
      <div>
        <div class="item-top"><h3>${esc(p.title)}</h3><span class="pill ${p.status === 'live' ? 'approved' : p.status === 'pending_review' ? 'pending' : 'rejected'}">${esc(LABEL[p.status])}</span></div>
        <p class="meta">${esc(p.plotId)} · submitted ${new Date(p.createdAt).toLocaleString('en-IN')}${p.enquiries ? ` · <strong>${p.enquiries} enquir${p.enquiries === 1 ? 'y' : 'ies'}</strong>` : ''}</p>
        <div class="pa-cols">
          ${row('Owner', `${p.ownerName} (${p.ownerRole})`)}${row('Phone', p.ownerPhone)}${row('Email', p.ownerEmail)}
          ${row('Type', p.type)}${row('Size', p.sizeText)}${row('Area', [p.locality, p.city].filter(Boolean).join(', '))}
          ${row('Address', p.address)}${row('Survey no.', p.surveyNo)}${row('Road', p.roadText + (p.roadWidthFt ? `, ${p.roadWidthFt} ft` : ''))}
          ${row('Frontage', p.frontageFt ? p.frontageFt + ' ft' : '')}${row('Zoning', p.zoning)}${row('Current use', p.currentUse)}
          ${row('Available', p.availableFrom)}${row('Prefers', p.preferenceText)}${row('Expected / month', p.expectedRent ? inr(p.expectedRent) : '')}
          ${row('Amenities', p.amenities.join(', '))}
        </div>
        ${p.description ? `<p class="item-body">${esc(p.description)}</p>` : ''}
        <div class="pa-docs">${p.mapUrl ? `<a class="btn ghost small" href="${esc(p.mapUrl)}" target="_blank" rel="noopener">📍 Map</a>` : ''}
          ${(p.videos || []).map((v, i) => `<a class="btn ghost small" href="${esc(v)}" target="_blank" rel="noopener">🎬 Video ${i + 1}</a>`).join('')}
          ${p.documents.map((d) => `<a class="btn ghost small" href="${esc(d.url)}" target="_blank" rel="noopener">📄 ${esc(d.kindText)}</a>`).join('') || '<span class="meta">No documents uploaded</span>'}
          <a class="btn ghost small" href="https://wa.me/${esc(p.ownerPhone.replace(/\D/g, ''))}" target="_blank" rel="noopener">WhatsApp owner</a></div>
        ${kycBlock(p.kyc)}
        ${p.reviewNote ? `<p class="meta">Reason given: ${esc(p.reviewNote)}</p>` : ''}
        <div class="pa-actions">${actions}</div>
      </div>
    </article>`;
  }

  // Potential leads' Google pins (from WhatsApp & Calls): the team approves the site from the pin
  let pins = [];
  const FUND = { self: 'will invest', investor: 'wants our investing partner' };
  function pinsHtml() {
    if (!pins.length) return '';
    const todo = pins.filter((l) => !l.siteStatus).length;
    return `<h2 style="margin:0 0 .3rem">Sites to approve (${todo})</h2>
      <p class="meta">Potential leads who signed the CTA or shared the location of their space on WhatsApp. Open the pin, check the site, then approve it or mark it not suitable. No pin yet? Ask them for the location in the chat.</p>
      ${pins.map((l) => `<article class="pa-item" style="grid-template-columns:1fr" data-pin="${esc(l.phone)}"><div>
        <div class="item-top"><h3>${esc(l.name || '+' + l.phone)}</h3>${l.ctaSigned ? '<span class="pill approved">CTA signed</span>' : ''}${l.siteStatus === 'approved' ? '<span class="pill approved">Site approved</span>' : l.siteStatus === 'rejected' ? '<span class="pill rejected">Not suitable</span>' : l.mapPin ? '<span class="pill pending">Pin to check</span>' : '<span class="pill pending">No Google pin yet</span>'}</div>
        <p class="meta">+${esc(l.phone)}${l.funding ? ` · ${esc(FUND[l.funding] || l.funding)}` : ''}${l.assignedName ? ` · with ${esc(l.assignedName)}` : ''}</p>
        ${l.aiSummary ? `<p class="item-body">${esc(l.aiSummary)}</p>` : ''}
        ${l.siteNote ? `<p class="meta">Note: ${esc(l.siteNote)}</p>` : ''}
        <div class="pa-actions">${l.mapPin ? `<a class="btn ghost small" href="${esc(l.mapPin)}" target="_blank" rel="noopener">📍 Open Google pin</a>` : ''}
          ${l.siteStatus !== 'approved' ? '<button class="btn small" type="button" data-site="approved">✓ Approve site</button>' : ''}
          ${l.siteStatus !== 'rejected' ? '<button class="btn warn small" type="button" data-site="rejected">Not suitable</button>' : ''}
          <a class="btn ghost small" href="#comms">Open chat in WhatsApp &amp; Calls</a></div>
      </div></article>`).join('')}<hr style="margin:1.6rem 0;border:0;border-top:1px solid var(--line)">`;
  }

  async function load() {
    const [d, hot] = await Promise.all([api('/plots/admin/list?status=' + status), api('/hub/leads?view=hot&limit=200').catch(() => null)]);
    data = d;
    pins = ((hot && hot.rows) || []).filter((l) => l.mapPin || l.ctaSigned).sort((a, b) => Boolean(a.siteStatus) - Boolean(b.siteStatus));
    if (typeof setCount === 'function') setCount('plots', (data.counts.pending_review || 0) + (data.counts.kyc || 0) + pins.filter((l) => !l.siteStatus).length);
    const nav = document.querySelector('[data-view="plots"]');
    if (nav) nav.dataset.count = data.counts.pending_review || '';
    box().innerHTML = `${pinsHtml()}<div class="view-tabs" role="group" aria-label="Status">${Object.entries(LABEL).map(([k, v]) =>
      `<button type="button" data-st="${k}" aria-pressed="${k === status}">${v} (${data.counts[k] || 0})</button>`).join('')}</div>
      ${data.plots.length ? data.plots.map(item).join('') : `<div class="list"><div class="empty"><strong>Nothing here</strong>${status === 'pending_review' ? `${w().Nouns} uploaded from dashboards (link: ${location.host}${w().formPath}) appear here with the owner's KYC.` : ''}</div></div>`}
      ${status === 'pending_review' && data.kycWaiting.length ? `<h2 style="margin-top:1.6rem">Aadhaar &amp; PAN to verify (${data.kycWaiting.length})</h2><p class="meta">People who added Aadhaar and PAN but have nothing waiting here.</p>
        ${data.kycWaiting.map((u) => `<article class="pa-item" style="grid-template-columns:1fr"><div>
          <div class="item-top"><h3>${esc(u.business || u.name)}</h3><span class="pill">${esc(u.role === 'business' ? 'owner' : u.role)}</span></div>
          <p class="meta">${esc(u.name)} · ${esc(u.email)} · ${esc(u.phone)}</p>
          ${kycBlock({ ...u.kyc, userId: u.userId })}
          <div class="pa-actions"><button class="btn small" type="button" data-kyc-only="${esc(u.userId)}">✓ Verify Aadhaar &amp; PAN</button></div></div></article>`).join('')}` : ''}`;
  }

  function editDialog(p) {
    let d = document.getElementById('plEdit');
    if (!d) { d = document.createElement('dialog'); d.id = 'plEdit'; d.className = 'gdialog'; document.body.appendChild(d); }
    const f = data.format;
    const sel = (name, entries, val) => `<select name="${name}">${entries.map(([k, v]) => `<option value="${esc(k)}" ${k === val ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>`;
    d.innerHTML = `<form class="gdialog-body" style="max-height:85vh;overflow:auto">
      <h2>Edit ${esc(p.plotId)}</h2>
      <div class="field"><label>Title</label><input name="title" value="${esc(p.title)}"></div>
      <div class="row"><div class="field"><label>Type</label>${sel('type', f.types.map((t) => [t, t]), p.type)}</div>
        <div class="field"><label>Size</label><div class="row"><input name="sizeValue" value="${esc(p.sizeValue)}">${sel('sizeUnit', Object.entries(f.units), p.sizeUnit)}</div></div></div>
      <div class="row"><div class="field"><label>Area / locality</label><input name="locality" value="${esc(p.locality)}"></div><div class="field"><label>City</label><input name="city" value="${esc(p.city)}"></div></div>
      <div class="field"><label>Full address (team only)</label><input name="address" value="${esc(p.address)}"></div>
      <div class="field"><label>Google Maps link (team only)</label><input name="mapUrl" value="${esc(p.mapUrl)}"></div>
      <div class="row"><div class="field"><label>Road</label>${sel('road', Object.entries(f.roads), p.road)}</div><div class="field"><label>Road width (ft)</label><input name="roadWidthFt" value="${esc(p.roadWidthFt || '')}"></div><div class="field"><label>Frontage (ft)</label><input name="frontageFt" value="${esc(p.frontageFt || '')}"></div></div>
      <div class="row"><div class="field"><label>Zoning</label>${sel('zoning', f.zoning.map((t) => [t, t]), p.zoning)}</div><div class="field"><label>Owner prefers</label>${sel('preference', Object.entries(f.preferences), p.preference)}</div></div>
      <div class="row"><div class="field"><label>Current use</label><input name="currentUse" value="${esc(p.currentUse)}"></div><div class="field"><label>Available from</label><input name="availableFrom" value="${esc(p.availableFrom)}"></div><div class="field"><label>Expected ₹/month</label><input name="expectedRent" value="${esc(p.expectedRent || '')}"></div></div>
      <div class="field"><label>Description (public)</label><textarea name="description" rows="4">${esc(p.description)}</textarea></div>
      <p class="error-box" role="alert"></p>
      <div class="gdialog-actions"><button type="button" class="btn ghost" data-close>Cancel</button><button type="submit" class="btn">Save</button></div>
    </form>`;
    d.querySelector('[data-close]').onclick = () => d.close();
    d.querySelector('form').onsubmit = async (e) => {
      e.preventDefault();
      try {
        await api(`/plots/admin/${p.id}`, { method: 'PATCH', body: { fields: Object.fromEntries(new FormData(e.target).entries()) } });
        d.close();
        toast('Saved');
        load();
      } catch (ex) { d.querySelector('.error-box').textContent = ex.message; }
    };
    d.showModal();
  }

  document.addEventListener('click', async (e) => {
    if (!box() || !box().contains(e.target)) return;
    const st = e.target.closest('[data-st]');
    if (st) { status = st.dataset.st; return load().catch((x) => toast(x.message, true)); }
    const sb = e.target.closest('[data-site]');
    if (sb) {
      const phone = sb.closest('[data-pin]').dataset.pin;
      let note = '';
      if (sb.dataset.site === 'rejected') { note = prompt('Why is the site not suitable? (for the team)', '') || ''; }
      sb.disabled = true;
      try { await api(`/hub/leads/${phone}`, { method: 'PATCH', body: { siteStatus: sb.dataset.site, siteNote: note } }); toast(sb.dataset.site === 'approved' ? 'Site approved' : 'Marked not suitable'); load(); }
      catch (ex) { toast(ex.message, true); sb.disabled = false; }
      return;
    }
    const kv = e.target.closest('[data-kyc-only]');
    if (kv) {
      kv.disabled = true;
      try { await api(`/kyc/user/${kv.dataset.kycOnly}/verify`, { method: 'POST', body: {} }); toast('KYC verified'); load(); } catch (ex) { toast(ex.message, true); kv.disabled = false; }
      return;
    }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const p = data.plots.find((x) => x.id === b.closest('[data-id]').dataset.id);
    const act = b.dataset.act;
    if (act === 'edit') return editDialog(p);
    let note = '';
    if (act === 'reject') { note = prompt('Reason (sent to the owner if they gave an email):', 'Please share clearer photos and the ownership document'); if (note === null) return; }
    if (act === 'remove' && !confirm(`Take this ${w().noun} down? It will no longer be shown publicly.`)) return;
    b.disabled = true;
    try {
      await api(`/plots/admin/${p.id}`, { method: 'PATCH', body: { action: act, note, verifyKyc: b.dataset.kyc === '1' } });
      toast({ approve: b.dataset.kyc === '1' ? `${w().Noun} published and Aadhaar/PAN verified` : 'Published – it is shown publicly now', reject: 'Rejected', remove: 'Taken down' }[act] || 'Done');
      load();
    } catch (ex) { toast(ex.message, true); b.disabled = false; }
  });

  window.loadPlots = load;
  // show how many plots wait for approval in the menu as soon as the dashboard opens
  api('/plots/admin/list?status=pending_review').then((r) => typeof setCount === 'function' && setCount('plots', (r.counts.pending_review || 0) + (r.counts.kyc || 0))).catch(() => {});
})();
