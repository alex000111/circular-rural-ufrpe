// Bridges between the web app and the device: Android shell messages + Screen Wake Lock.

/** True inside the Onde? Android app (WebView shell). */
export function isAndroidShell() {
  return typeof navigator !== 'undefined' && /OndeUFRPE-Android/.test(navigator.userAgent || '');
}

/** Tells the Android shell about beacon state (keeps screen on + shows the ongoing notification). */
export function notifyNative(type) {
  try {
    window.OndeAndroid?.postMessage(type);
  } catch {
    /* not inside the Android app */
  }
}

let wakeLock = null;
let wantWakeLock = false;

async function acquire() {
  if (!wantWakeLock || wakeLock || !('wakeLock' in navigator) || document.hidden) return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => {
      wakeLock = null;
    });
  } catch {
    wakeLock = null; // denied (battery saver, unsupported) — the beacon still works while the screen is on
  }
}

/** Keeps the screen on while the student is broadcasting the bus position. */
export function keepScreenOn(on) {
  wantWakeLock = on;
  if (on) acquire();
  else if (wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
}

export function wakeLockSupported() {
  return typeof navigator !== 'undefined' && ('wakeLock' in navigator || isAndroidShell());
}

if (typeof document !== 'undefined') {
  // The browser drops the wake lock when the tab is hidden; take it back when the student returns.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) acquire();
  });
}
