// Dismisses the quick brand splash screen cleanly under strict CSP (no inline script needed).
(function () {
  const splash = document.getElementById('ondeSplash');
  if (!splash) return;
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const dismiss = () => {
    splash.classList.add('is-hidden');
    setTimeout(() => splash.remove(), 350);
  };
  if (reduced) {
    splash.remove();
    return;
  }
  splash.addEventListener('click', dismiss, { once: true });
  window.addEventListener('load', () => setTimeout(dismiss, 950), { once: true });
  setTimeout(dismiss, 2200);
})();
