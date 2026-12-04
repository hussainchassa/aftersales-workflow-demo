/*
 * Live mode's brake approval call to a volunteer from the audience. The repair order's
 * "Get approval and order" opens this form first: their name, their mobile number, and a
 * box saying they've agreed to take the call. Leaving it empty plays the scripted call
 * with Ms. Shaw instead.
 *
 * Their details only ever live in this tab's memory:
 *   - nothing is put in browser storage, and the fields have autocomplete off, outside a
 *     <form>, so the browser doesn't offer to remember them
 *   - the number shows only its last four digits once it's typed, and is dropped as soon
 *     as the switchboard has dialled it (Live.callVolunteer)
 *   - the name stays on screen until Reset or a reload, so the room sees the result
 */
window.Volunteer = (function () {
  'use strict';

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ic = (name, cls) => `<svg class="i ${cls || ''}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

  // NANP area codes outside the US and Canada, and premium-rate 900. The switchboard checks
  // again (switchboard/lib/outbound.js): this is only so the form can say so straight away.
  const NOT_US_OR_CANADA = ['242', '246', '264', '268', '284', '345', '441', '473', '649', '658', '664', '721', '758', '767', '784', '809', '829', '849', '868', '869', '876', '900'];

  /** A US or Canadian number's ten digits, or null. */
  function tenDigits(text) {
    let d = String(text || '').replace(/\D/g, '');
    if (d.length === 11 && d[0] === '1') d = d.slice(1);
    return /^[2-9]\d{2}[2-9]\d{6}$/.test(d) && !NOT_US_OR_CANADA.includes(d.slice(0, 3)) ? d : null;
  }

  // The number typed in, held here only until the call is placed. The name is kept for a
  // second try (after no answer, say) until Reset.
  let number = null;
  let lastName = '';
  let roId = null;

  const $ = (id) => document.getElementById(id);

  /** What the Call button does now, and whether it can. */
  function state() {
    const name = $('vol-name').value.trim();
    const typed = $('vol-phone').value.trim();
    if (!name && !typed) return { go: 'script', label: 'Play the scripted call', ok: true };
    const first = name.split(/\s+/)[0];
    const why = !name ? 'Type their name.' : !number ? 'Type a US or Canadian mobile number.' : !$('vol-agree').checked ? "Check that they've agreed to take this call." : '';
    return { go: 'call', label: first ? `Call ${first}` : 'Call', ok: !why, why };
  }

  function update() {
    const s = state();
    const go = $('vol-go');
    go.innerHTML = `${ic(s.go === 'call' ? 'phone' : 'play', 'sm')} ${esc(s.label)}`;
    go.disabled = !s.ok;
    go.title = s.why || '';
  }

  /** The number field, once left: kept here and shown as its last four digits, or an error. */
  function takeNumber() {
    const field = $('vol-phone');
    if (field.dataset.masked && field.value === field.dataset.masked) return;
    delete field.dataset.masked;
    const typed = field.value.trim();
    const d = tenDigits(typed);
    number = d;
    $('vol-err').textContent = typed && !d ? 'US and Canadian mobile numbers only.' : '';
    if (d) {
      field.value = window.Vehicles.masked(d);
      field.dataset.masked = field.value;
    }
    update();
  }

  function close() {
    number = null;
    const el = $('vol');
    if (el) el.remove();
  }

  /** Opens the form for a repair order's recommended work. */
  function open(id) {
    if (window.Call.live()) { window.App.toast('Another call is on screen.'); return; }
    const ro = window.RepairOrders.get(Number(id));
    const finding = ro && ro.findings.find((f) => f.status === 'recommended');
    if (!finding) return;
    close();
    roId = ro.id;
    const car = window.Vehicles.lookup(ro.reg);
    const carName = car ? `${car.make} ${car.model.split(' ')[0]}` : ro.vehicle;
    const el = document.createElement('div');
    el.id = 'vol';
    el.className = 'vol-back';
    el.innerHTML = `<div class="vol" role="dialog" aria-modal="true" aria-labelledby="vol-h">
      <div class="vol-top"><span class="vol-ic">${ic('phone')}</span><div><b id="vol-h">Who's taking the call?</b>
        <span>About ${esc(carName)} on repair order ${ro.id}: ${esc(finding.title.toLowerCase())}, ${esc(window.L.money(window.RepairOrders.findingPrice(finding)))}</span></div></div>
      <p class="vol-p">Type in the volunteer's name and mobile number. They take over this repair order for the call. Leave both empty to play the scripted call with ${esc(ro.customer)}.</p>
      <label class="vol-f"><span>Name</span><input id="vol-name" autocomplete="off" spellcheck="false" maxlength="60" placeholder="Jordan Lee"></label>
      <label class="vol-f"><span>Mobile number</span><input id="vol-phone" type="tel" inputmode="tel" autocomplete="off" maxlength="20" placeholder="(407) 555-0123"><small id="vol-err" role="alert"></small></label>
      <label class="vol-ok"><input id="vol-agree" type="checkbox"> They've agreed to take this call</label>
      <div class="vol-acts"><button class="btn s p" id="vol-go"></button><button class="btn s" id="vol-cancel">Cancel</button></div>
      <div class="vol-note">${ic('lock', 'sm')}<span>Kept in this tab's memory only. The number is dropped once it's dialled, and the call is deleted from ElevenLabs after it ends.</span></div>
    </div>`;
    document.body.appendChild(el);
    $('vol-name').value = lastName;
    $('vol-name').addEventListener('input', update);
    $('vol-agree').addEventListener('change', update);
    const phone = $('vol-phone');
    phone.addEventListener('focus', () => { if (phone.dataset.masked) phone.select(); });
    phone.addEventListener('input', () => { if (phone.value !== phone.dataset.masked) { number = null; update(); } });
    phone.addEventListener('blur', takeNumber);
    $('vol-cancel').addEventListener('click', close);
    $('vol-go').addEventListener('click', go);
    el.addEventListener('click', (e) => { if (e.target === el) close(); });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close();
      if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') { takeNumber(); go(); }
    });
    update();
    $('vol-name').focus();
  }

  function go() {
    takeNumber();
    const s = state();
    if (!s.ok) return;
    const id = roId;
    if (s.go === 'script') {
      close();
      window.Call.startApproval(id);
      return;
    }
    const name = $('vol-name').value.trim().replace(/\s+/g, ' ');
    const digits = number;
    lastName = name;
    close();
    window.Live.callVolunteer({ roId: id, name, number: digits });
  }

  // Reset puts Ms. Shaw back, so the form forgets the name too.
  window.Call.on('reset', () => { lastName = ''; });

  return { open, close, tenDigits };
})();
