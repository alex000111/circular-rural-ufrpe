// Admin moderation panel (/admin.html). Uses the app's own login session (same origin).
import { loadAuthToken } from './sync.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = ts => (ts ? new Date(ts).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const ago = ts => {
  const min = Math.round((Date.now() - ts) / 60000);
  return min < 1 ? 'agora' : min < 60 ? `há ${min} min` : `há ${Math.round(min / 60)} h`;
};
const ALERT_LABEL = { quebrou: '🔧 Quebrou', bloqueio: '🚧 Bloqueio', sem_circular: '🚫 Sem circular', normalizou: '✅ Normalizou' };

let data = null;

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.add('hidden'), 3500);
}

async function api(path, body = {}) {
  try {
    const resp = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountToken: loadAuthToken() || undefined, ...body })
    });
    const json = await resp.json().catch(() => ({}));
    return { status: resp.status, ...json };
  } catch {
    return { status: 0, error: 'Sem conexão.' };
  }
}

/** Two-step button: first click arms it, second click (within 4 s) runs the action. */
function confirmButton(btn, label, action) {
  btn.addEventListener('click', async () => {
    if (btn.dataset.armed !== '1') {
      btn.dataset.armed = '1';
      btn.dataset.original = btn.textContent;
      btn.textContent = label;
      setTimeout(() => {
        if (btn.isConnected && btn.dataset.armed === '1') {
          btn.dataset.armed = '';
          btn.textContent = btn.dataset.original;
        }
      }, 4000);
      return;
    }
    btn.disabled = true;
    await action();
  });
}

// ── Rendering ────────────────────────────────────────────────────────────────
function renderOverview() {
  const t = data.totals;
  const stats = [
    ['Contas', t.accounts],
    ['E-mail confirmado', t.verifiedAccounts],
    ['Contas @ufrpe.br', t.ufrpeAccounts],
    ['Visitantes com pontos', t.guests],
    ['Relatos ativos', t.activeSightings],
    ['Alertas ativos', t.activeAlerts],
    ['GPS ao vivo', t.liveBeacons],
    ['Esperando ("Onde?")', t.waitingNow],
    ['Vouchers emitidos', t.vouchersIssued],
    ['Vouchers usados', t.vouchersUsed],
    ['Aparelhos bloqueados', t.blocked]
  ];
  $('statsNow').innerHTML = stats.map(([k, v]) => `<div class="stat"><strong>${v}</strong><span>${esc(k)}</span></div>`).join('');

  const cols = [
    ['activeDevices', 'Aparelhos'],
    ['sightings', 'Relatos'],
    ['confirmations', 'Confirm.'],
    ['onde', '"Onde?"'],
    ['alerts', 'Alertas'],
    ['gpsMinutes', 'Min. GPS'],
    ['registrations', 'Cadastros'],
    ['redemptions', 'Resgates'],
    ['vouchersUsed', 'Vouchers usados']
  ];
  $('dailyTable').innerHTML = data.daily.length
    ? `<thead><tr><th>Dia</th>${cols.map(([, l]) => `<th class="num">${l}</th>`).join('')}</tr></thead><tbody>${data.daily
        .slice()
        .reverse()
        .map(d => `<tr><td>${d.day.slice(8, 10)}/${d.day.slice(5, 7)}</td>${cols.map(([k]) => `<td class="num">${d[k] || 0}</td>`).join('')}</tr>`)
        .join('')}</tbody>`
    : '<tbody><tr><td class="empty">Ainda sem dados. Os números começam a aparecer conforme o app é usado.</td></tr></tbody>';

  $('topTable').innerHTML = data.topContributors.length
    ? `<thead><tr><th>Nome</th><th class="num">XP</th><th class="num">Relatos</th></tr></thead><tbody>${data.topContributors
        .map(c => `<tr><td>${esc(c.nickname)}</td><td class="num">${c.xp}</td><td class="num">${c.reports}</td></tr>`)
        .join('')}</tbody>`
    : '<tbody><tr><td class="empty">Ninguém pontuou ainda.</td></tr></tbody>';
}

function reportItem(r, kind) {
  const what =
    kind === 'alert'
      ? `${ALERT_LABEL[r.kind] || esc(r.kind)} · ${esc(r.stopName)}`
      : `${r.status === 'parado' ? '🟡 Parado' : '🔵 Passou'} em ${esc(r.stopName)}${r.crowding ? ` · ${esc(r.crowding)}` : ''}`;
  const votes = kind === 'alert' ? '' : ` · 👍 ${r.confirmations} · 👎 ${r.dismissals}`;
  return `
    <div class="item">
      <div>
        <strong>${what}</strong>
        <div class="muted">${esc(r.nickname)} ${r.hasAccount ? '<span class="pill">conta</span>' : '<span class="pill">visitante</span>'} · ${ago(r.ts)}${votes}</div>
        ${r.note ? `<div>“${esc(r.note)}”</div>` : ''}
        <div class="muted mono">${esc(r.authorId)}</div>
      </div>
      <div class="item-actions">
        <button class="btn btn-sm btn-ghost" data-del="${esc(r.id)}" data-kind="${kind}">Apagar</button>
        <button class="btn btn-sm btn-danger" data-block="${esc(r.authorId)}">Bloquear autor</button>
      </div>
    </div>`;
}

function renderReports() {
  $('sightingsList').innerHTML = data.sightings.length ? data.sightings.map(s => reportItem(s, 'sighting')).join('') : '<p class="empty">Nenhum relato ativo agora.</p>';
  $('alertsList').innerHTML = data.alerts.length ? data.alerts.map(a => reportItem(a, 'alert')).join('') : '<p class="empty">Nenhum alerta ativo agora.</p>';
  document.querySelectorAll('[data-del]').forEach(btn =>
    confirmButton(btn, 'Confirmar?', async () => {
      const res = await api('/api/admin/report/delete', { kind: btn.dataset.kind, id: btn.dataset.del });
      toast(res.ok ? 'Relato apagado.' : res.error || 'Erro.');
      load();
    })
  );
  document.querySelectorAll('[data-block]').forEach(btn =>
    confirmButton(btn, 'Confirmar bloqueio?', async () => {
      const res = await api('/api/admin/block', { authorId: btn.dataset.block, reason: 'Relato indevido', removeContent: true });
      toast(res.ok ? `Aparelho bloqueado${res.blockedAccount ? ` (conta de ${res.blockedAccount} também)` : ''}; relatos removidos.` : res.error || 'Erro.');
      load();
    })
  );
}

function renderPartners() {
  $('rewardChecks').innerHTML = data.rewards
    .map(r => `<label><input type="checkbox" name="rewardIds" value="${esc(r.id)}" /> ${esc(r.icon)} ${esc(r.title)}</label>`)
    .join('');
  $('partnersList').innerHTML = data.partners.length
    ? data.partners
        .map(
          p => `
      <div class="item">
        <div>
          <strong>${esc(p.name)}</strong> ${p.active ? '<span class="pill pill-ok">ativo</span>' : '<span class="pill pill-used">desativado</span>'}
          <div class="muted">${p.rewards.map(esc).join(' · ')}</div>
          <div class="muted">${p.validations} validações · último uso: ${fmt(p.lastUsedAt)}</div>
        </div>
        <div class="item-actions">${p.active ? `<button class="btn btn-sm btn-danger" data-revoke="${esc(p.id)}">Desativar PIN</button>` : ''}</div>
      </div>`
        )
        .join('')
    : '<p class="empty">Nenhum parceiro ainda. Crie o primeiro acima.</p>';
  document.querySelectorAll('[data-revoke]').forEach(btn =>
    confirmButton(btn, 'Confirmar?', async () => {
      const res = await api('/api/admin/partner/revoke', { partnerId: btn.dataset.revoke });
      toast(res.ok ? 'PIN desativado.' : res.error || 'Erro.');
      load();
    })
  );
}

function renderVouchers() {
  const q = $('voucherFilter').value.trim().toLowerCase();
  const list = data.vouchers.filter(v => !q || v.code.toLowerCase().includes(q) || String(v.nickname).toLowerCase().includes(q));
  $('vouchersTable').innerHTML = list.length
    ? `<thead><tr><th>Código</th><th>Recompensa</th><th>Estudante</th><th>Emitido</th><th>Situação</th></tr></thead><tbody>${list
        .map(
          v => `<tr>
        <td class="mono">${esc(v.code)}</td>
        <td>${esc(v.icon || '')} ${esc(v.title)}</td>
        <td>${esc(v.nickname)}</td>
        <td>${fmt(v.issuedAt)}</td>
        <td>${v.status === 'usado' ? `<span class="pill pill-used">usado ${fmt(v.usedAt)}</span><div class="muted">${esc(v.usedByName || '')}</div>` : '<span class="pill pill-ok">disponível</span>'}</td>
      </tr>`
        )
        .join('')}</tbody>`
    : '<tbody><tr><td class="empty">Nenhum voucher encontrado.</td></tr></tbody>';
}

function renderBlocked() {
  $('blockedList').innerHTML = data.blocked.length
    ? data.blocked
        .map(
          b => `
      <div class="item">
        <div>
          <strong class="mono">${esc(b.authorId)}</strong>${b.account ? ` · conta de ${esc(b.account)}` : ''}
          <div class="muted">${esc(b.reason)} · ${fmt(b.at)}</div>
        </div>
        <div class="item-actions"><button class="btn btn-sm btn-ghost" data-unblock="${esc(b.authorId)}">Desbloquear</button></div>
      </div>`
        )
        .join('')
    : '<p class="empty">Nenhum aparelho bloqueado.</p>';
  document.querySelectorAll('[data-unblock]').forEach(btn =>
    confirmButton(btn, 'Confirmar?', async () => {
      const res = await api('/api/admin/unblock', { authorId: btn.dataset.unblock });
      toast(res.ok ? 'Desbloqueado.' : res.error || 'Erro.');
      load();
    })
  );
}

async function loadBackups() {
  const res = await api('/api/admin/backups');
  if (!res.ok) {
    $('backupsList').innerHTML = `<p class="empty">${esc(res.error || 'Não foi possível listar os backups.')}</p>`;
    return;
  }
  $('backupsList').innerHTML = res.backups.length
    ? res.backups
        .map(
          b => `
      <div class="item">
        <div>
          <strong>${fmt(b.createdAt)}</strong> <span class="pill">${esc(b.reason)}</span>
          <div class="muted">${b.counts.accounts ?? 0} contas · ${b.counts.vouchers ?? 0} vouchers · ${b.counts.partners ?? 0} parceiros</div>
        </div>
        <div class="item-actions">
          <button class="btn btn-sm btn-ghost" data-download="${esc(b.key)}">Baixar</button>
          <button class="btn btn-sm btn-danger" data-restore="${esc(b.key)}">Restaurar</button>
        </div>
      </div>`
        )
        .join('')
    : '<p class="empty">Nenhum backup ainda. O primeiro automático sai na próxima madrugada, ou clique em "Fazer backup agora".</p>';
  document.querySelectorAll('[data-download]').forEach(btn =>
    btn.addEventListener('click', async () => {
      const r = await api('/api/admin/backup/download', { key: btn.dataset.download });
      if (!r.ok) return toast(r.error || 'Erro ao baixar.');
      const blob = new Blob([JSON.stringify(r.backup, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `onde-backup-${btn.dataset.download.replace('/', '-')}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    })
  );
  document.querySelectorAll('[data-restore]').forEach(btn =>
    confirmButton(btn, 'Substituir os dados atuais?', async () => {
      const r = await api('/api/admin/backup/restore', { key: btn.dataset.restore });
      toast(r.ok ? 'Dados restaurados. Um backup do estado anterior foi guardado.' : r.error || 'Erro ao restaurar.');
      load();
    })
  );
}

async function load() {
  const res = await api('/api/admin/overview');
  if (!res.ok) {
    $('panel').classList.add('hidden');
    $('denied').classList.remove('hidden');
    $('whoami').textContent = res.status === 0 ? 'Sem conexão' : 'Sem permissão';
    return;
  }
  data = res;
  $('denied').classList.add('hidden');
  $('panel').classList.remove('hidden');
  $('whoami').textContent = `Atualizado ${fmt(res.now)}`;
  renderOverview();
  renderReports();
  renderPartners();
  renderVouchers();
  renderBlocked();
  loadBackups();
}

// ── Events ───────────────────────────────────────────────────────────────────
const adminTabs = [...document.querySelectorAll('[role=tab]')];
function activateAdminTab(tab) {
  adminTabs.forEach(t => t.setAttribute('aria-selected', String(t === tab)));
  document.querySelectorAll('[data-panel]').forEach(p => p.classList.toggle('hidden', p.dataset.panel !== tab.dataset.tab));
}
adminTabs.forEach((tab, idx) => {
  tab.addEventListener('click', () => activateAdminTab(tab));
  tab.addEventListener('keydown', ev => {
    let next = -1;
    if (ev.key === 'ArrowRight') next = (idx + 1) % adminTabs.length;
    else if (ev.key === 'ArrowLeft') next = (idx - 1 + adminTabs.length) % adminTabs.length;
    else if (ev.key === 'Home') next = 0;
    else if (ev.key === 'End') next = adminTabs.length - 1;
    if (next >= 0) {
      ev.preventDefault();
      adminTabs[next].focus();
      activateAdminTab(adminTabs[next]);
    }
  });
});

$('btnRefresh').addEventListener('click', load);
$('btnBackupNow').addEventListener('click', async () => {
  const r = await api('/api/admin/backup/create');
  toast(r.ok ? 'Backup criado.' : r.error || 'Erro ao criar backup.');
  loadBackups();
});
$('voucherFilter').addEventListener('input', () => data && renderVouchers());

$('partnerForm').addEventListener('submit', async ev => {
  ev.preventDefault();
  const rewardIds = [...document.querySelectorAll('input[name=rewardIds]:checked')].map(i => i.value);
  const res = await api('/api/admin/partner/create', { name: $('partnerNameInput').value, rewardIds });
  if (!res.ok) {
    toast(res.error || 'Erro ao criar parceiro.');
    return;
  }
  const link = `${location.origin}/parceiro.html`;
  $('newPin').classList.remove('hidden');
  $('newPin').innerHTML = `
    <div class="result result-warn">
      <h3>PIN de ${esc(res.partner.name)}</h3>
      <div class="pin-box">${esc(res.pin)}</div>
      <p class="muted" style="margin:0;">Anote e entregue ao parceiro junto com o link <strong>${esc(link)}</strong>. <strong>Este PIN não será mostrado de novo.</strong> Se perder, desative e crie outro.</p>
    </div>`;
  $('partnerForm').reset();
  await load();
});

load();
