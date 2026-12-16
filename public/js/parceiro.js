// Partner voucher validation page (/parceiro.html).
const PIN_KEY = 'onde_partner_pin';
const $ = id => document.getElementById(id);

const store = {
  get() {
    try {
      return localStorage.getItem(PIN_KEY) || '';
    } catch {
      return '';
    }
  },
  set(v) {
    try {
      v ? localStorage.setItem(PIN_KEY, v) : localStorage.removeItem(PIN_KEY);
    } catch {
      /* private mode: PIN only lives in memory */
    }
  }
};

let pin = store.get();
let partner = null;
let lastChecked = null;

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = ts => (ts ? new Date(ts).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.add('hidden'), 3500);
}

async function api(path, body) {
  try {
    const resp = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ partnerPin: pin, ...body }) });
    const data = await resp.json().catch(() => ({}));
    return { status: resp.status, ...data };
  } catch {
    return { status: 0, error: 'Sem conexão. Verifique a internet e tente de novo.' };
  }
}

function showLoggedIn() {
  $('loginCard').classList.add('hidden');
  $('checkCard').classList.remove('hidden');
  $('btnLogout').classList.remove('hidden');
  $('partnerName').textContent = partner.name;
  $('acceptsLine').textContent = `Vouchers aceitos aqui: ${partner.rewards.join(' · ')}`;
  $('codeInput').focus();
}

function showLoggedOut() {
  partner = null;
  $('loginCard').classList.remove('hidden');
  $('checkCard').classList.add('hidden');
  $('btnLogout').classList.add('hidden');
  $('partnerName').textContent = 'Área de parceiros';
  $('result').innerHTML = '';
}

async function login(candidate) {
  pin = candidate.trim().toUpperCase();
  const res = await api('/api/partner/login', {});
  if (res.ok) {
    partner = res.partner;
    store.set(pin);
    showLoggedIn();
    return true;
  }
  store.set('');
  pin = '';
  showLoggedOut();
  if (candidate) toast(res.error || 'PIN inválido.');
  return false;
}

function renderResult(v, { justUsed = false, error = '' } = {}) {
  lastChecked = v;
  let cls = 'result-ok';
  let title = '✅ Voucher válido';
  let help = 'Entregue o item ao estudante e toque em "Confirmar uso". O código não poderá ser usado de novo.';
  if (justUsed) {
    title = '🎉 Uso confirmado!';
    help = 'Pronto: o voucher foi marcado como usado.';
  } else if (v.status === 'usado') {
    cls = 'result-bad';
    title = '⛔ Este voucher já foi usado';
    help = 'Não entregue o item novamente.';
  } else if (!v.allowed) {
    cls = 'result-warn';
    title = '⚠️ Este voucher não é aceito aqui';
    help = error || 'Ele é de outro tipo de recompensa. Oriente o estudante a usá-lo no parceiro certo.';
  }
  $('result').innerHTML = `
    <div class="result ${cls}">
      <h3>${title}</h3>
      <dl>
        <dt>Recompensa</dt><dd>${esc(v.icon || '')} ${esc(v.title)}</dd>
        <dt>Estudante</dt><dd>${esc(v.nickname)}</dd>
        <dt>Código</dt><dd class="mono">${esc(v.code)}</dd>
        <dt>Emitido em</dt><dd>${fmt(v.issuedAt)}</dd>
        ${v.status === 'usado' ? `<dt>Usado em</dt><dd>${fmt(v.usedAt)}${v.usedByName ? ` · ${esc(v.usedByName)}` : ''}</dd>` : ''}
      </dl>
      <p class="muted" style="margin:0 0 10px;">${esc(help)}</p>
      ${v.status !== 'usado' && v.allowed && !justUsed ? '<button id="btnRedeem" class="btn btn-gold" type="button">Confirmar uso</button>' : ''}
      ${justUsed || v.status === 'usado' || !v.allowed ? '<button id="btnNext" class="btn btn-ghost" type="button">Verificar outro código</button>' : ''}
    </div>`;
  $('btnRedeem')?.addEventListener('click', redeem);
  $('btnNext')?.addEventListener('click', () => {
    $('result').innerHTML = '';
    $('codeInput').value = '';
    $('codeInput').focus();
  });
  ($('btnRedeem') || $('btnNext'))?.focus();
}

async function redeem() {
  const btn = $('btnRedeem');
  btn.disabled = true;
  btn.textContent = 'Confirmando…';
  const res = await api('/api/partner/redeem', { code: lastChecked.code });
  if (res.ok) renderResult(res.voucher, { justUsed: true });
  else if (res.voucher) renderResult(res.voucher, { error: res.error });
  else {
    btn.disabled = false;
    btn.textContent = 'Confirmar uso';
    toast(res.error || 'Não foi possível confirmar.');
  }
}

$('loginForm').addEventListener('submit', ev => {
  ev.preventDefault();
  login($('pinInput').value);
});

$('codeInput').addEventListener('input', ev => {
  let v = ev.target.value.toUpperCase().replace(/^ONDE-?UFRPE-?/, '').replace(/[^0-9A-F]/g, '').slice(0, 8);
  if (v.length > 4) v = `${v.slice(0, 4)}-${v.slice(4)}`;
  ev.target.value = v;
});

$('checkForm').addEventListener('submit', async ev => {
  ev.preventDefault();
  const raw = $('codeInput').value;
  $('result').innerHTML = '<p class="muted">Verificando…</p>';
  const res = await api('/api/partner/check', { code: raw });
  if (res.status === 401) {
    showLoggedOut();
    toast('Seu PIN foi desativado. Fale com a equipe do Onde?.');
    return;
  }
  if (res.ok) renderResult(res.voucher);
  else $('result').innerHTML = `<div class="result result-bad"><h3>❌ ${esc(res.error || 'Erro ao verificar.')}</h3></div>`;
});

$('btnLogout').addEventListener('click', () => {
  store.set('');
  pin = '';
  showLoggedOut();
});

if (pin) login(pin);
