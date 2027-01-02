/**
 * Pre-paint theme & color-scheme bootstrap.
 * Loaded synchronously as an external classic script in <head> to prevent FOUC
 * while preserving the strict CSP (script-src 'self', zero 'unsafe-inline').
 */
(() => {
  const THEME_KEY = "dnd_tabletop_theme_v1";
  let stored = null;
  try {
    stored = localStorage.getItem(THEME_KEY);
  } catch {
    stored = null;
  }

  const meta = document.querySelector('meta[name="color-scheme"]');
  if (stored === "light" || stored === "dark") {
    document.documentElement.dataset.theme = stored;
    if (meta) meta.content = stored;
    return;
  }

  const prefersLight =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: light)").matches;
  document.documentElement.dataset.theme = prefersLight ? "light" : "dark";
  if (meta) meta.content = "light dark";
})();

(() => {
  try {
    if (localStorage.getItem("dnd_tabletop_low_detail_v1") === "1") {
      document.documentElement.dataset.lowDetail = "true";
    }
  } catch {
    // ignore
  }
})();
