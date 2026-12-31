// Onde? — Circular UFRPE · "Install the app" guide (iPhone step-by-step + Android Chrome install button)

import { isAndroidShell } from '../native.js';
import { toast } from './helpers.js';

const DISMISS_KEY = 'circular_ufrpe:install_hint_dismissed_at';
const DISMISS_DAYS = 14;
let deferredPrompt = null;

const ua = () => (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '');

export function platformInfo() {
  const agent = ua();
  const isIOS = /iPad|iPhone|iPod/.test(agent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone =
    navigator.standalone === true || (typeof matchMedia !== 'undefined' && matchMedia('(display-mode: standalone)').matches);
  // In-app browsers (Instagram, Facebook, Gmail, Google app…) have no "Add to Home Screen".
  const inAppBrowser = /FBAN|FBAV|Instagram|Line\/|GSA\/|Twitter|LinkedInApp|Snapchat/.test(agent);
  const isAndroid = /Android/.test(agent);
  return { isIOS, isAndroid, standalone, inAppBrowser, androidShell: isAndroidShell() };
}

function recentlyDismissed() {
  try {
    const at = Number(localStorage.getItem(DISMISS_KEY) || 0);
    return Date.now() - at < DISMISS_DAYS * 24 * 3600 * 1000;
  } catch {
    return false;
  }
}

function rememberDismiss() {
  try {
    localStorage.setItem(DISMISS_KEY, String(Date.now()));
  } catch {
    /* ignore */
  }
}

const SHARE_ICON =
  '<svg class="ios-share-ico" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12 2l4 4-1.4 1.4L13 5.8V15h-2V5.8L9.4 7.4 8 6l4-4zM5 10h3v2H6v8h12v-8h-2v-2h3a1 1 0 011 1v10a1 1 0 01-1 1H5a1 1 0 01-1-1V11a1 1 0 011-1z"/></svg>';

function sheetHtml(info) {
  if (info.isIOS && info.inAppBrowser) {
    return `
      <h2 id="installTitle">📲 Instale o Onde? no iPhone</h2>
      <p>Você abriu o link dentro de outro app. Para instalar:</p>
      <ol>
        <li>Toque em <strong>⋯</strong> ou <strong>${SHARE_ICON}</strong> e escolha <strong>Abrir no Safari</strong>.</li>
        <li>No Safari, siga os passos de instalação que vão aparecer.</li>
      </ol>`;
  }
  if (info.isIOS) {
    return `
      <h2 id="installTitle">📲 Instale o Onde? no iPhone</h2>
      <p>Fica na tela inicial como um app, abre mais rápido e funciona até sem internet.</p>
      <ol>
        <li>Toque no botão <strong>Compartilhar</strong> ${SHARE_ICON} (na barra do Safari, embaixo ou em cima).</li>
        <li>Role e toque em <strong>Adicionar à Tela de Início</strong>.</li>
        <li>Toque em <strong>Adicionar</strong>. Pronto: o ícone do Onde? aparece junto dos seus apps.</li>
      </ol>
      <p class="install-note">Dica: para transmitir o GPS ("Estou no Circular"), deixe o app aberto com a tela ligada.</p>`;
  }
  return `
    <h2 id="installTitle">📲 Instale o Onde? no celular</h2>
    <p>Fica na tela inicial como um app, abre mais rápido e funciona até sem internet.</p>
    ${deferredPrompt ? '<button id="btnInstallNow" class="btn-install" type="button">Instalar app</button>' : '<p>No Chrome, toque em <strong>⋮</strong> → <strong>Instalar app</strong> (ou <strong>Adicionar à tela inicial</strong>).</p>'}`;
}

let previousInstallFocus = null;

export function openInstallGuide({ force = false } = {}) {
  const info = platformInfo();
  if (info.standalone || info.androidShell) {
    if (force) toast('O Onde? já está instalado neste aparelho. 🎉');
    return false;
  }
  const sheet = document.getElementById('installSheet');
  if (!sheet) return false;
  previousInstallFocus = document.activeElement;
  sheet.querySelector('.install-body').innerHTML = sheetHtml(info);
  sheet.classList.remove('hidden');
  sheet.querySelector('#btnInstallNow')?.addEventListener('click', async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice.catch(() => null);
    deferredPrompt = null;
    closeInstallGuide(false);
  });
  sheet.querySelector('.install-close')?.focus();
  return true;
}

export function closeInstallGuide(remember = true) {
  const sheet = document.getElementById('installSheet');
  if (!sheet || sheet.classList.contains('hidden')) return;
  sheet.classList.add('hidden');
  if (remember) rememberDismiss();
  if (previousInstallFocus && typeof previousInstallFocus.focus === 'function') {
    previousInstallFocus.focus();
  }
  previousInstallFocus = null;
}

/** Shows the guide once (then every 14 days) on phones that are not using the installed app yet. */
export function initInstallGuide({ delayMs = 4000, isBusy = () => false } = {}) {
  window.addEventListener('beforeinstallprompt', ev => {
    ev.preventDefault();
    deferredPrompt = ev;
  });
  document.getElementById('installSheet')?.addEventListener('click', ev => {
    if (ev.target.closest('.install-close')) closeInstallGuide(true);
  });
  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && !document.getElementById('installSheet')?.classList.contains('hidden')) closeInstallGuide(true);
  });
  const info = platformInfo();
  if (info.standalone || info.androidShell || (!info.isIOS && !info.isAndroid) || recentlyDismissed()) return;
  // Wait for the guided tour / any open modal to finish (checks every 5 s for up to 3 min).
  let tries = 0;
  const attempt = () => {
    if (!isBusy()) openInstallGuide();
    else if (++tries < 36) setTimeout(attempt, 5000);
  };
  setTimeout(attempt, delayMs);
}
