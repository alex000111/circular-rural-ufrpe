// Onde? — Circular UFRPE · Student portal: account, score and rewards
// (split from the original single-file app.js; see public/js/app.js for boot order)

import { REWARDS_CATALOG, levelForXp } from '../../shared/geo-engine.js';
import { loadAuthToken, loadProfile, saveAuthToken, saveProfile } from '../sync.js';
import { accountTrap, sync } from './context.js';
import { els } from './dom.js';
import { escapeHtml, toast } from './helpers.js';
import { renderProfile } from './render.js';
import { closeRouteEditor } from './route-editor.js';
import { S } from './state.js';

// =========================================================================
// Student Account Portal (Optional Login, Score Dashboard & Rewards Exchange)
// =========================================================================
export function setAccountState(acc) {
  S.currentAccount = acc || null;
  if (S.currentAccount) {
    const profile = loadProfile();
    profile.nickname = S.currentAccount.nickname || profile.nickname;
    profile.xp = S.currentAccount.xp ?? profile.xp;
    profile.pointsBalance = S.currentAccount.pointsBalance ?? profile.pointsBalance;
    profile.reports = S.currentAccount.reports ?? profile.reports;
    saveProfile(profile);
  }
  renderAccountHeader();
  renderAccountPortal();
}

const USER_ICON_SVG =
  '<svg class="account-user-svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 20c1.5-3.8 4.8-5.5 8-5.5s6.5 1.7 8 5.5"/></svg>';

export function renderAccountHeader() {
  const isAdmin = Boolean(S.currentAccount?.isAdmin);
  els.btnEditRoute.classList.toggle('hidden', !isAdmin);
  els.lnkAdminPanel?.classList.toggle('hidden', !isAdmin || sync.mode === 'local');
  // The shared simulator changes what EVERY student sees, so only admins get it (offline it stays local).
  els.btnDemo.classList.toggle('hidden', !(isAdmin || sync.mode === 'local'));
  if (!isAdmin && S.isEditingRoute) {
    closeRouteEditor(true);
  }
  if (S.currentAccount) {
    if (isAdmin) els.accountBtnIcon.textContent = '🛡️';
    else if (S.currentAccount.isUfrpeEmail) els.accountBtnIcon.textContent = '🎓';
    else els.accountBtnIcon.innerHTML = USER_ICON_SVG;
    const first = String(S.currentAccount.nickname || 'Conta').split(' ')[0].slice(0, 12);
    els.accountBtnLabel.textContent = first;
    els.accountPtsPill.textContent = `${S.currentAccount.pointsBalance || 0} pts`;
    els.accountPtsPill.classList.remove('hidden');
  } else {
    els.accountBtnIcon.innerHTML = USER_ICON_SVG;
    els.accountBtnLabel.textContent = 'Entrar';
    els.accountPtsPill.classList.add('hidden');
  }
}

export async function refreshAccountState() {
  const token = loadAuthToken();
  if (!token) {
    setAccountState(null);
    return;
  }
  const res = await sync.post('/api/account/me', {});
  if (res.ok && res.authenticated && res.account) {
    setAccountState(res.account);
  } else if (res.ok && res.authenticated === false) {
    saveAuthToken('');
    setAccountState(null);
  }
}

export function setAuthFormMode(mode) {
  const isReg = mode === 'register';
  els.authModeRegisterBtn.classList.toggle('active', isReg);
  els.authModeLoginBtn.classList.toggle('active', !isReg);
  els.authModeRegisterBtn.setAttribute('aria-selected', String(isReg));
  els.authModeLoginBtn.setAttribute('aria-selected', String(!isReg));
  els.registerForm.classList.toggle('hidden', !isReg);
  els.loginForm.classList.toggle('hidden', isReg);
  els.authErrorBox.classList.add('hidden');
}

export function showAuthError(msg) {
  els.authErrorBox.textContent = msg;
  els.authErrorBox.classList.remove('hidden');
}

export function switchPortalTab(tabName) {
  document.querySelectorAll('.portal-tab').forEach(btn => {
    const on = btn.dataset.portalTab === tabName;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('.portal-pane').forEach(pane => {
    pane.classList.toggle('active', pane.id === `portalPane-${tabName}`);
  });
  renderAccountPortal();
}

export function openAccountModal(initialTab = 'auth') {
  renderAccountPortal();
  switchPortalTab(initialTab);
  els.accountModal.classList.remove('hidden');
  accountTrap.activate();
  refreshAccountState();
}

export function closeAccountModal() {
  if (els.accountModal.classList.contains('hidden')) return;
  els.accountModal.classList.add('hidden');
  accountTrap.deactivate();
}

export function renderAccountPortal() {
  if (!els.accountModal) return;
  const profile = loadProfile();
  const signedIn = Boolean(S.currentAccount);

  els.authGuestView.classList.toggle('hidden', signedIn);
  els.authSignedInView.classList.toggle('hidden', !signedIn);

  const xp = signedIn ? (S.currentAccount.xp || 0) : (profile.xp || 0);
  const balance = signedIn ? (S.currentAccount.pointsBalance || 0) : (profile.pointsBalance ?? profile.xp ?? 0);
  const reports = signedIn ? (S.currentAccount.reports || 0) : (profile.reports || 0);
  const lvl = levelForXp(xp);
  const rank = signedIn && S.currentAccount.rank ? `#${S.currentAccount.rank}` : '—';

  const isAdmin = Boolean(S.currentAccount?.isAdmin);
  els.adminActiveBanner?.classList.toggle('hidden', !isAdmin);
  els.adminUnlockBox?.classList.toggle('hidden', isAdmin);

  if (signedIn) {
    els.accAvatarBadge.textContent = lvl.badge;
    els.accDisplayName.textContent = S.currentAccount.nickname;
    els.accEmailLine.textContent = S.currentAccount.email;
    els.accCourseLine.textContent = S.currentAccount.course || 'Campus Dois Irmãos · UFRPE';
    els.accPointsHero.textContent = `${balance} pts`;
    const badges = S.currentAccount.badges?.length
      ? S.currentAccount.badges
      : ['🌱 Olheiro Cadastrado'];
    els.accBadgesRow.innerHTML = badges
      .map(b => `<span class="ufrpe-badge-chip">${escapeHtml(b)}</span>`)
      .join('');
    const pending = Boolean(S.currentAccount.pendingVerification) && sync.mode !== 'local';
    els.verifyEmailBox?.classList.toggle('hidden', !pending);
    if (els.verifyEmailTarget) els.verifyEmailTarget.textContent = S.currentAccount.email;
  } else if (els.regNick && !els.regNick.value && profile.nickname && profile.nickname !== 'Estudante Rural') {
    els.regNick.value = profile.nickname;
  }

  // Score Dashboard Pane
  els.scoreBalanceVal.textContent = `${balance} pts`;
  els.scoreXpVal.textContent = `${xp} XP`;
  els.scoreRankVal.textContent = rank;
  els.scoreReportsVal.textContent = String(reports);
  els.scoreLevelTitle.textContent = `${lvl.badge} ${lvl.title}`;
  els.scoreLevelFill.style.width = `${Math.round(lvl.progress * 100)}%`;
  els.scoreNextHint.textContent = lvl.next
    ? `Faltam ${lvl.next.minXp - xp} XP p/ ${lvl.next.title}`
    : 'Nível máximo UFRPE! 🏆';

  // Rewards Exchange Pane
  els.rewardsWalletBalance.textContent = `${balance} pts`;
  els.rewardsWalletHint.textContent = signedIn ? 'Conta ativa · pronto p/ troca' : 'Entre na aba Conta p/ resgatar';
  els.rewardsWalletHint.className = signedIn ? 'badge badge-gps' : 'badge badge-sight';

  const catalog = S.snapshot?.rewardsCatalog || REWARDS_CATALOG;
  const redemptions = signedIn ? (S.currentAccount.redemptions || []) : [];

  const catalogHtml = catalog.map(r => {
    const owned = !r.repeatable && redemptions.some(x => x.rewardId === r.id);
    const canAfford = signedIn && !owned && balance >= r.cost;
    const btnText = owned
      ? '✓ Já desbloqueado'
      : !signedIn
        ? 'Entrar p/ trocar'
        : balance >= r.cost
          ? 'Resgatar agora'
          : `Faltam ${r.cost - balance} pts`;
    const noteField = r.id === 'voto_roadmap' && signedIn
      ? `<input type="text" class="roadmap-note-input" data-roadmap-note maxlength="140" placeholder="Qual melhoria você gostaria de priorizar? (opcional)" aria-label="Sugestão de melhoria para o Onde? UFRPE" />`
      : '';
    return `
      <div class="reward-card">
        <div class="reward-top">
          <div class="reward-title-wrap">
            <span class="reward-ico" aria-hidden="true">${r.icon}</span>
            <div>
              <strong style="font-size:0.86rem;">${escapeHtml(r.title)}</strong>
              <div><span class="badge ${r.category === 'comunidade' ? 'badge-gps' : 'badge-history'}">${escapeHtml(r.tag)}</span></div>
            </div>
          </div>
          <span class="reward-cost">${r.cost} pts</span>
        </div>
        <p class="reward-desc">${escapeHtml(r.description)}</p>
        ${noteField}
        <div class="reward-foot">
          <span class="muted-meta">${r.repeatable ? 'Resgate ilimitado com saldo' : 'Item único de perfil'}</span>
          <button type="button" class="btn-redeem" data-redeem-id="${escapeHtml(r.id)}" ${owned || (signedIn && !canAfford) ? 'disabled' : ''}>${btnText}</button>
        </div>
      </div>`;
  }).join('');

  if (els.rewardsCatalogList.dataset.lastHtml !== catalogHtml) {
    const activeRedeem = els.rewardsCatalogList.contains(document.activeElement)
      ? document.activeElement.getAttribute('data-redeem-id')
      : null;
    const draftRoadmapNote = els.rewardsCatalogList.querySelector('[data-roadmap-note]')?.value || '';
    els.rewardsCatalogList.innerHTML = catalogHtml;
    els.rewardsCatalogList.dataset.lastHtml = catalogHtml;
    if (draftRoadmapNote) {
      const inp = els.rewardsCatalogList.querySelector('[data-roadmap-note]');
      if (inp) inp.value = draftRoadmapNote;
    }
    if (activeRedeem) {
      const match = els.rewardsCatalogList.querySelector(`[data-redeem-id="${activeRedeem}"]`);
      if (match) match.focus({ preventScroll: true });
    }

    els.rewardsCatalogList.querySelectorAll('[data-redeem-id]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!S.currentAccount) {
          switchPortalTab('auth');
          toast('Crie ou entre na sua conta grátis para resgatar recompensas!');
          return;
        }
        const rewardId = btn.dataset.redeemId;
        const note = rewardId === 'voto_roadmap'
          ? (els.rewardsCatalogList.querySelector('[data-roadmap-note]')?.value || '').trim()
          : '';
        const res = await sync.post('/api/rewards/redeem', { rewardId, note });
        if (res.ok) {
          if (res.account) setAccountState(res.account);
          renderProfile();
          toast(`🎉 Resgate concluído! Código: ${res.redemption?.code || 'confirmado'}`);
        } else {
          toast(res.error || 'Não foi possível concluir o resgate.');
        }
      });
    });
  }

  const vouchersHtml = redemptions.length === 0
    ? `<div class="empty-state">Nenhum resgate ainda. Colabore relatando o Circular e troque seus pontos aqui!</div>`
    : redemptions.map(rd => {
        const dt = new Date(rd.redeemedAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
        const usedAt = rd.usedAt ? new Date(rd.usedAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
        const status =
          rd.status === 'usado'
            ? `<span class="badge badge-history">✓ Usado ${usedAt}${rd.usedByName ? ` · ${escapeHtml(rd.usedByName)}` : ''}</span>`
            : rd.status === 'voucher_emitido'
              ? '<span class="badge badge-gps">Disponível · mostre o código ao parceiro</span>'
              : '';
        return `
          <div class="voucher-card${rd.status === 'usado' ? ' voucher-used' : ''}">
            <div>
              <strong style="font-size:0.82rem;">${rd.icon} ${escapeHtml(rd.title)}</strong>
              <div class="muted-meta">${dt} · ${rd.cost} pts · ${escapeHtml(rd.tag || '')}</div>
              ${status ? `<div style="margin-top:4px;">${status}</div>` : ''}
            </div>
            <div style="display:flex;align-items:center;gap:6px;">
              <span class="voucher-code">${escapeHtml(rd.code)}</span>
              <button type="button" class="btn-chip" data-copy-voucher="${escapeHtml(rd.code)}" aria-label="Copiar código ${escapeHtml(rd.code)}">📋</button>
            </div>
          </div>`;
      }).join('');

  if (els.myVouchersList.dataset.lastHtml !== vouchersHtml) {
    els.myVouchersList.innerHTML = vouchersHtml;
    els.myVouchersList.dataset.lastHtml = vouchersHtml;
    els.myVouchersList.querySelectorAll('[data-copy-voucher]').forEach(btn => {
      btn.addEventListener('click', () => {
        const code = btn.dataset.copyVoucher;
        navigator.clipboard?.writeText(code).then(
          () => toast(`Código ${code} copiado!`),
          () => toast(`Código: ${code}`)
        );
      });
    });
  }
}
