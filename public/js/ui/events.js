// Onde? — Circular UFRPE · Event bindings for the whole interface
// (split from the original single-file app.js; see public/js/app.js for boot order)

import { openInstallGuide } from './install.js';
import { deriveInstitutionalName, validateDisplayName } from '../../shared/geo-engine.js';
import { UFRPE_CAMPUS } from '../../shared/ufrpe-route.js';
import { getA11yPrefs, resetA11yPrefs, speakPortuguese } from '../a11y.js';
import { loadProfile, saveAuthToken, saveProfile, saveServerUrl } from '../sync.js';
import { closeAccountModal, openAccountModal, setAccountState, setAuthFormMode, showAuthError, switchPortalTab } from './account.js';
import { activateTab, bindTablistArrows, closeA11yModal, closeMenuModal, closeReportModal, openA11yModal, openMenuModal, openReportModal, setModalMode, shareToWhatsApp, syncServerUrlUI } from './actions.js';
import { locateNearestStop, restartBeaconWatch, startBeacon, stopBeacon } from './beacon.js';
import { sync } from './context.js';
import { els } from './dom.js';
import { applyTheme, speakCurrentStatus, syncA11yControlsUI, toast, updateA11y } from './helpers.js';
import { closePostTripPrompt, renderProfile, updateBeaconPowerUI } from './render.js';
import { closeRouteEditor, copyDraftJson, openRouteEditor, previewDraftOnRoads, renderDraftList, renderDraftMapLayers, saveDraftRoute } from './route-editor.js';
import { S, dismissedWazePrompts } from './state.js';
import { TOUR_STEPS, closeTour, positionTourSpotlight, renderTourStep, setMyStop, startTour, switchView } from './tour.js';

export function bindEvents() {
  els.modalStopGrid.addEventListener('click', ev => {
    const btn = ev.target.closest('.stop-pick-chip');
    if (!btn) return;
    S.selectedModalStop = btn.dataset.stop;
    els.modalStopGrid.querySelectorAll('.stop-pick-chip').forEach(b => {
      const on = b === btn;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  });

  // Shift switcher ('auto' | 'day' | 'evening' | 'night')
  document.querySelectorAll('.shift-pill').forEach(btn => {
    btn.addEventListener('click', async () => {
      const mode = btn.dataset.shift;
      const res = await sync.post('/api/shift', { mode });
      if (res.ok) {
        const msg = mode === 'night'
          ? 'Visualizando Rota Noturna (19h–22h30 · Pesca e Zootecnia fechadas).'
          : mode === 'evening'
            ? 'Visualizando Transição 18h–19h (Pesca fechada às 18h · Zootecnia aberta até 19h).'
            : mode === 'day'
              ? 'Visualizando Rota Diurna completa (07h–18h · com Zootecnia e Pesca).'
              : 'Modo automático ativado pelo horário de Recife.';
        toast(msg);
      }
    });
  });

  // Route & Stop Editor events
  els.btnEditRoute.addEventListener('click', () => {
    if (S.isEditingRoute) closeRouteEditor(false);
    else openRouteEditor();
  });
  els.btnCancelEdit.addEventListener('click', () => closeRouteEditor(false));
  els.btnClearDraft.addEventListener('click', () => {
    S.draftStops = [];
    renderDraftList();
    renderDraftMapLayers();
    toast('Rascunho limpo! Agora clique no mapa onde o Circular realmente para.');
  });
  els.btnPreviewRoute.addEventListener('click', previewDraftOnRoads);
  els.btnCopyDraft.addEventListener('click', copyDraftJson);
  els.btnSaveRoute.addEventListener('click', saveDraftRoute);

  els.btnTheme.addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') || 'light';
    const next = cur === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    toast(next === 'dark' ? 'Tema escuro ativado.' : 'Tema claro ativado.');
  });

  els.btnA11y.addEventListener('click', openA11yModal);
  els.btnCloseA11y.addEventListener('click', closeA11yModal);
  els.a11yModal.addEventListener('click', ev => {
    if (ev.target === els.a11yModal) closeA11yModal();
  });

  // Student Account Portal & Rewards Events
  els.btnAccount.addEventListener('click', () => openAccountModal(S.currentAccount ? 'score' : 'auth'));
  els.btnCloseAccount.addEventListener('click', closeAccountModal);
  els.accountModal.addEventListener('click', ev => {
    if (ev.target === els.accountModal) closeAccountModal();
  });
  els.btnOlheirosAccount?.addEventListener('click', () => openAccountModal(S.currentAccount ? 'score' : 'auth'));
  els.btnOlheirosRewards?.addEventListener('click', () => openAccountModal('rewards'));
  els.btnPortalGoRewards?.addEventListener('click', () => switchPortalTab('rewards'));
  els.btnPortalReplayTour?.addEventListener('click', () => {
    closeAccountModal();
    startTour(0);
  });

  document.querySelectorAll('.portal-tab').forEach(btn => {
    btn.addEventListener('click', () => switchPortalTab(btn.dataset.portalTab));
  });
  bindTablistArrows('.portal-tabs .portal-tab', btn => switchPortalTab(btn.dataset.portalTab));

  els.authModeRegisterBtn.addEventListener('click', () => setAuthFormMode('register'));
  els.authModeLoginBtn.addEventListener('click', () => setAuthFormMode('login'));

  els.regEmail.addEventListener('input', () => {
    const email = els.regEmail.value.trim();
    const derived = deriveInstitutionalName(email);
    if (derived) {
      els.regNick.value = derived;
      if (els.regNickHint) {
        els.regNickHint.textContent = `🎓 Nome pareado automaticamente com sua conta @ufrpe.br: "${derived}".`;
      }
    } else if (els.regNickHint) {
      els.regNickHint.textContent = 'Use seu nome real. Nomes esdrúxulos ou de baixo calão são bloqueados.';
    }
  });

  els.registerForm.addEventListener('submit', async ev => {
    ev.preventDefault();
    els.authErrorBox.classList.add('hidden');
    const email = els.regEmail.value.trim();
    const rawNick = els.regNick.value.trim() || deriveInstitutionalName(email);
    const check = validateDisplayName(rawNick, { email });
    if (!check.ok) {
      if (check.suggestedName) els.regNick.value = check.suggestedName;
      showAuthError(check.error);
      return;
    }
    const res = await sync.post('/api/auth/register', {
      nickname: check.value,
      email,
      course: els.regCourse.value.trim(),
      password: els.regPassword.value
    });
    if (res.ok && res.token) {
      saveAuthToken(res.token);
      setAccountState(res.account);
      els.regPassword.value = '';
      renderProfile();
      if (res.needsVerification) {
        switchPortalTab('auth');
        toast(res.verificationEmailSent === false && sync.mode !== 'local'
          ? `🎓 Conta criada (+${res.welcomeBonus || 20} pts)! O envio de e-mail não está configurado neste servidor; peça o código à equipe.`
          : `🎓 Bem-vindo(a), ${res.account.nickname}! +${res.welcomeBonus || 20} pts. Confira seu e-mail para confirmar a conta.`);
      } else {
        switchPortalTab('score');
        toast(`🎓 Bem-vindo(a), ${res.account.nickname}! Você ganhou +${res.welcomeBonus || 20} pts de boas-vindas!`);
      }
    } else {
      if (res.suggestedName) els.regNick.value = res.suggestedName;
      showAuthError(res.error || 'Não foi possível criar sua conta.');
    }
  });

  els.loginForm.addEventListener('submit', async ev => {
    ev.preventDefault();
    els.authErrorBox.classList.add('hidden');
    const res = await sync.post('/api/auth/login', {
      email: els.loginEmail.value.trim(),
      password: els.loginPassword.value
    });
    if (res.ok && res.token) {
      saveAuthToken(res.token);
      setAccountState(res.account);
      els.loginPassword.value = '';
      renderProfile();
      switchPortalTab('score');
      toast(`👋 Olá de volta, ${res.account.nickname}! Saldo: ${res.account.pointsBalance} pts.`);
    } else {
      showAuthError(res.error || 'E-mail ou senha inválidos.');
    }
  });

  els.btnLogout.addEventListener('click', async () => {
    await sync.post('/api/auth/logout', {});
    saveAuthToken('');
    setAccountState(null);
    switchPortalTab('auth');
    toast('Você saiu da conta. Pode continuar usando o mapa normalmente!');
  });

  els.verifyEmailBox?.addEventListener('submit', async ev => {
    ev.preventDefault();
    const code = els.verifyCodeInput.value.replace(/\D/g, '');
    if (code.length !== 6) {
      toast('Digite os 6 dígitos do código.', 'assertive');
      return;
    }
    const res = await sync.post('/api/auth/verify', { code });
    if (res.ok && res.account) {
      els.verifyCodeInput.value = '';
      setAccountState(res.account);
      renderProfile();
      toast('✅ E-mail confirmado! Selo e vouchers liberados.');
    } else {
      toast(res.error || 'Código inválido.', 'assertive');
    }
  });

  els.btnResendCode?.addEventListener('click', async () => {
    const res = await sync.post('/api/auth/resend', {});
    toast(res.ok ? '📧 Novo código enviado para seu e-mail.' : res.error || 'Não foi possível reenviar agora.', res.ok ? undefined : 'assertive');
  });

  els.deleteAccountForm?.addEventListener('submit', async ev => {
    ev.preventDefault();
    const res = await sync.post('/api/account/delete', { password: els.deleteAccountPassword.value });
    if (res.ok) {
      els.deleteAccountPassword.value = '';
      els.deleteAccountBox.open = false;
      saveAuthToken('');
      setAccountState(null);
      switchPortalTab('auth');
      toast('Sua conta e os dados ligados a ela foram excluídos.');
    } else {
      toast(res.error || 'Não foi possível excluir a conta.', 'assertive');
    }
  });

  els.adminUnlockForm?.addEventListener('submit', async ev => {
    ev.preventDefault();
    const key = els.adminKeyInput.value.trim();
    if (!key) return;
    const res = await sync.post('/api/admin/login', { adminKey: key });
    if (res.ok && res.account) {
      if (res.token) saveAuthToken(res.token);
      els.adminKeyInput.value = '';
      setAccountState(res.account);
      renderProfile();
      toast('🛡️ Modo Administrador ativado! Botão "🛡️ Editar paradas" liberado no mapa.');
    } else {
      toast(res.error || 'Chave de administrador inválida.', 'assertive');
    }
  });

  // Quick Menu Modal (☰) & Shift Chip
  els.btnMenu.addEventListener('click', openMenuModal);
  document.getElementById('btnInstallGuide')?.addEventListener('click', () => {
    closeMenuModal();
    openInstallGuide({ force: true });
  });
  els.btnCloseMenu.addEventListener('click', closeMenuModal);
  els.menuModal.addEventListener('click', ev => {
    if (ev.target === els.menuModal) closeMenuModal();
  });
  els.btnShiftChip?.addEventListener('click', openMenuModal);

  els.serverUrlForm?.addEventListener('submit', async ev => {
    ev.preventDefault();
    const raw = els.serverUrlInput.value.trim();
    const saved = saveServerUrl(raw);
    if (raw && !saved) {
      toast('Informe uma URL válida começando com https:// ou http://', 'assertive');
      return;
    }
    syncServerUrlUI();
    await sync.reconnect();
    toast(saved ? `Conectando ao servidor: ${saved}` : 'Restaurado para servidor padrão.');
  });

  els.btnClearServerUrl?.addEventListener('click', async () => {
    saveServerUrl('');
    syncServerUrlUI();
    await sync.reconnect();
    toast('Endereço de servidor restaurado para o padrão.');
  });

  // Guided Tour Events
  els.btnTour.addEventListener('click', () => {
    closeMenuModal();
    startTour(0);
  });
  els.btnTourSkip.addEventListener('click', () => {
    closeTour(true);
    toast('Tour pulado. Você pode reabrir pelo menu ☰ → Rever Tour Guiado!');
  });
  els.btnTourPrev.addEventListener('click', () => {
    if (S.tourStepIdx > 0) {
      S.tourStepIdx -= 1;
      renderTourStep();
    }
  });
  els.btnTourNext.addEventListener('click', () => {
    if (S.tourStepIdx < TOUR_STEPS.length - 1) {
      S.tourStepIdx += 1;
      renderTourStep();
    } else {
      closeTour(true);
      toast('🎉 Tudo pronto! Bom trajeto pela UFRPE!');
    }
  });
  window.addEventListener('resize', () => {
    if (S.tourActive) positionTourSpotlight(TOUR_STEPS[S.tourStepIdx]?.selector);
  });

  document.querySelectorAll('.scale-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const scale = Number(btn.dataset.scale);
      updateA11y({ fontScale: scale }, `Tamanho do texto ajustado para ${scale}%.`);
    });
  });

  els.swHighContrast.addEventListener('click', () => {
    const next = !getA11yPrefs().highContrast;
    updateA11y({ highContrast: next }, next ? 'Alto contraste WCAG AAA ativado.' : 'Alto contraste desativado.');
  });

  els.swColorblind.addEventListener('click', () => {
    const next = !getA11yPrefs().colorblindSafe;
    updateA11y({ colorblindSafe: next }, next ? 'Paleta para daltonismo ativada.' : 'Paleta padrão restaurada.');
  });

  els.swEasyRead.addEventListener('click', () => {
    const next = !getA11yPrefs().easyRead;
    updateA11y({ easyRead: next }, next ? 'Leitura facilitada (Atkinson Hyperlegible) ativada.' : 'Fonte padrão restaurada.');
  });

  els.swLargeTargets.addEventListener('click', () => {
    const next = !getA11yPrefs().largeTargets;
    updateA11y({ largeTargets: next }, next ? 'Botões grandes e modo foco ativados.' : 'Tamanho padrão de botões restaurado.');
  });

  els.swReducedMotion.addEventListener('click', () => {
    const next = !getA11yPrefs().reducedMotion;
    updateA11y({ reducedMotion: next }, next ? 'Animações reduzidas ativadas.' : 'Animações padrão ativadas.');
  });

  els.swAutoSpeak.addEventListener('click', () => {
    const next = !getA11yPrefs().autoSpeak;
    updateA11y({ autoSpeak: next }, next ? 'Anúncios automáticos em voz alta ativados.' : 'Anúncios automáticos em voz alta desativados.');
    if (next) speakPortuguese('Anúncios automáticos em voz alta ativados para o Circular da UFRPE.');
  });

  els.swVLibras.addEventListener('click', () => {
    const next = !getA11yPrefs().vlibras;
    updateA11y({ vlibras: next }, next ? 'Tradutor em Libras (VLibras) ativado no canto da tela.' : 'VLibras ocultado.');
  });

  els.btnA11ySpeakNow.addEventListener('click', speakCurrentStatus);
  els.btnSpeakStatus.addEventListener('click', speakCurrentStatus);

  els.btnA11ySwitchLine.addEventListener('click', () => {
    if (S.isEditingRoute) closeRouteEditor(true);
    switchView('line');
    closeA11yModal();
    toast('Modo Linha Rápida (texto acessível) aberto.');
  });

  els.btnA11yReset.addEventListener('click', () => {
    resetA11yPrefs();
    syncA11yControlsUI();
    toast('Preferências de acessibilidade restauradas para o padrão.');
  });

  // Global keyboard shortcuts (Alt+A, Alt+O, Alt+1, Alt+2)
  document.addEventListener('keydown', ev => {
    if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const key = ev.key.toLowerCase();
    if (key === 'a') {
      ev.preventDefault();
      if (els.a11yModal.classList.contains('hidden')) openA11yModal();
      else closeA11yModal();
    } else if (key === 'o') {
      ev.preventDefault();
      speakCurrentStatus();
    } else if (key === '1') {
      ev.preventDefault();
      els.btnOnde.click();
    } else if (key === '2') {
      ev.preventDefault();
      openReportModal('sighting');
    }
  });

  els.btnDemo.addEventListener('click', async () => {
    const next = !S.snapshot?.demoActive;
    const res = await sync.post('/api/demo', { enabled: next });
    if (res.ok) {
      closeMenuModal();
      toast(next ? 'Simulação de teste iniciada na rota atual!' : 'Simulação encerrada.');
    }
  });

  els.viewMapBtn.addEventListener('click', () => switchView('map'));
  els.viewLineBtn.addEventListener('click', () => {
    if (S.isEditingRoute) closeRouteEditor(true);
    switchView('line');
  });
  bindTablistArrows('.map-float-seg .seg-btn', btn => switchView(btn.id === 'viewMapBtn' ? 'map' : 'line'));

  els.btnLocateMe.addEventListener('click', locateNearestStop);
  els.btnRecenter.addEventListener('click', () => {
    switchView('map');
    S.map?.setView(UFRPE_CAMPUS.center, UFRPE_CAMPUS.defaultZoom, { animate: !getA11yPrefs().reducedMotion });
  });

  els.myStopSelect.addEventListener('change', () => setMyStop(els.myStopSelect.value));

  els.btnOnde.addEventListener('click', async () => {
    const res = await sync.post('/api/onde', { stopId: S.myStopId });
    if (res.ok) {
      const st = S.activeStops.find(s => s.id === S.myStopId);
      toast(`"Onde?" enviado de ${st?.shortName}! Colegas próximos foram alertados.`);
      renderProfile();
    } else {
      toast(res.error || 'Aguarde um instante.');
    }
  });

  els.btnSawBus.addEventListener('click', () => openReportModal('sighting'));
  els.btnOnBoard.addEventListener('click', startBeacon);
  els.btnStopBeacon.addEventListener('click', () => stopBeacon(false));
  els.btnShareWhatsApp.addEventListener('click', shareToWhatsApp);

  els.btnConfirmLatest.addEventListener('click', async () => {
    const sid = els.btnConfirmLatest.dataset.sightingId;
    if (!sid) return;
    const res = await sync.post('/api/confirm', { sightingId: sid });
    if (res.ok) {
      toast(`Obrigado! Confirmação aumentou a precisão (+${res.xpEarned || 8} XP).`);
      renderProfile();
    } else {
      toast(res.error || 'Não foi possível confirmar.');
    }
  });

  els.btnDismissLatest.addEventListener('click', async () => {
    const sid = els.btnDismissLatest.dataset.sightingId;
    if (!sid) return;
    const res = await sync.post('/api/dismiss', { sightingId: sid });
    if (res.ok) {
      toast(`Valeu! Mapa atualizado: Circular já saiu (+${res.xpEarned || 6} XP).`);
      renderProfile();
    } else {
      toast(res.error || 'Não foi possível atualizar.');
    }
  });

  // Waze contextual proximity / stop prompt actions
  els.btnCloseWazePrompt.addEventListener('click', () => {
    const sid = els.wazePromptCard.dataset.sightingId;
    if (sid) dismissedWazePrompts.add(sid);
    els.wazePromptCard.classList.add('hidden');
  });

  els.btnWazeYes.addEventListener('click', async () => {
    const sid = els.wazePromptCard.dataset.sightingId;
    if (!sid) return;
    const res = await sync.post('/api/confirm', { sightingId: sid });
    if (res.ok) {
      toast(`Confirmado! Precisão aumentada (+${res.xpEarned || 8} XP).`);
      renderProfile();
    } else {
      toast(res.error || 'Não foi possível confirmar.');
    }
  });

  els.btnWazeGone.addEventListener('click', async () => {
    const sid = els.wazePromptCard.dataset.sightingId;
    if (!sid) return;
    const res = await sync.post('/api/dismiss', { sightingId: sid });
    if (res.ok) {
      toast(`Atualizado! Avisado que o Circular já saiu (+${res.xpEarned || 6} XP).`);
      renderProfile();
    } else {
      toast(res.error || 'Não foi possível atualizar.');
    }
  });

  // Google Maps 1-tap Post-Trip feedback card actions
  els.postTripCard.querySelectorAll('.pt-crowd-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      const next = S.postTripCrowd === btn.dataset.ptCrowd ? '' : btn.dataset.ptCrowd;
      S.postTripCrowd = next;
      els.postTripCard.querySelectorAll('.pt-crowd-chip').forEach(b => {
        const on = b.dataset.ptCrowd === next;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
      els.btnSendPostTrip.disabled = !S.postTripCrowd && !S.postTripRamp;
    });
  });

  els.postTripCard.querySelectorAll('.pt-ramp-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      const next = S.postTripRamp === btn.dataset.ptRamp ? '' : btn.dataset.ptRamp;
      S.postTripRamp = next;
      els.postTripCard.querySelectorAll('.pt-ramp-chip').forEach(b => {
        const on = b.dataset.ptRamp === next;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
      els.btnSendPostTrip.disabled = !S.postTripCrowd && !S.postTripRamp;
    });
  });

  els.btnSendPostTrip.addEventListener('click', async () => {
    if (!S.postTripCrowd && !S.postTripRamp) return;
    const res = await sync.post('/api/feedback', {
      crowding: S.postTripCrowd || null,
      accessibility: S.postTripRamp || null
    });
    if (res.ok) {
      closePostTripPrompt();
      toast(`Obrigado! Histórico e status atualizados (+${res.xpEarned || 10} XP).`);
      renderProfile();
    } else {
      toast(res.error || 'Não foi possível enviar o feedback.');
    }
  });

  els.btnSkipPostTrip.addEventListener('click', closePostTripPrompt);
  els.btnClosePostTrip.addEventListener('click', closePostTripPrompt);

  els.btnBeaconEco.addEventListener('click', () => {
    S.beaconManualEco = !S.beaconManualEco;
    updateBeaconPowerUI();
    restartBeaconWatch();
    toast(S.beaconManualEco
      ? 'Modo Economia de Bateria ativado no GPS (envio a cada 25s).'
      : 'GPS adaptativo padrão restaurado.');
  });

  els.btnAlertNormalized.addEventListener('click', async () => {
    const res = await sync.post('/api/alert', { kind: 'normalizou', stopId: S.myStopId });
    if (res.ok) toast('Aviso atualizado: Circular voltou a rodar!');
  });

  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => activateTab(btn.dataset.tab));
  });
  bindTablistArrows('.tabs-bar .tab-btn', btn => activateTab(btn.dataset.tab));

  els.nickForm.addEventListener('submit', ev => {
    ev.preventDefault();
    if (S.currentAccount) {
      toast('Seu nome está pareado à sua conta cadastrada.');
      return;
    }
    const raw = els.nickInput.value.trim();
    const check = validateDisplayName(raw);
    if (!check.ok) {
      toast(check.error, 'assertive');
      return;
    }
    const p = loadProfile();
    p.nickname = check.value;
    saveProfile(p);
    toast(`Nome salvo: ${p.nickname}`);
    renderProfile();
  });

  els.btnCloseModal.addEventListener('click', closeReportModal);
  els.reportModal.addEventListener('click', ev => {
    if (ev.target === els.reportModal) closeReportModal();
  });
  els.modeSightingBtn.addEventListener('click', () => setModalMode('sighting'));
  els.modeAlertBtn.addEventListener('click', () => setModalMode('alert'));

  document.querySelectorAll('.choice-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      S.selectedStatus = btn.dataset.status;
      document.querySelectorAll('.choice-chip').forEach(b => {
        const on = b === btn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
    });
  });

  document.querySelectorAll('.crowd-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      S.selectedCrowd = btn.dataset.crowd;
      document.querySelectorAll('.crowd-chip').forEach(b => {
        const on = b === btn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
    });
  });

  document.querySelectorAll('.ramp-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      S.selectedRamp = btn.dataset.ramp;
      document.querySelectorAll('.ramp-chip').forEach(b => {
        const on = b === btn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
    });
  });

  document.querySelectorAll('.alert-kind-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      S.selectedAlertKind = btn.dataset.kind;
      document.querySelectorAll('.alert-kind-chip').forEach(b => {
        const on = b === btn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
    });
  });

  els.sightingForm.addEventListener('submit', async ev => {
    ev.preventDefault();
    const res = await sync.post('/api/sighting', {
      stopId: S.selectedModalStop,
      status: S.selectedStatus,
      crowding: S.selectedCrowd,
      accessibility: S.selectedRamp || null,
      note: els.sightingNote.value.trim()
    });
    if (res.ok) {
      els.sightingNote.value = '';
      closeReportModal();
      toast(`Avistamento publicado! (+${res.xpEarned || 15} XP)`);
      renderProfile();
    } else {
      toast(res.error || 'Erro ao enviar.');
    }
  });

  els.alertForm.addEventListener('submit', async ev => {
    ev.preventDefault();
    const res = await sync.post('/api/alert', {
      kind: S.selectedAlertKind,
      stopId: els.alertStopSelect.value || null,
      note: els.alertNote.value.trim()
    });
    if (res.ok) {
      els.alertNote.value = '';
      closeReportModal();
      toast('Aviso operacional enviado para o campus!', 'assertive');
      renderProfile();
    } else {
      toast(res.error || 'Erro ao enviar aviso.');
    }
  });
}
