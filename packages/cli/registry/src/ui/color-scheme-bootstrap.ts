// Classic blocking theme bootstrap (zero import/export so it loads via <script src="..."> under script-src 'self').
(() => {
  try {
    const root = document.documentElement;
    const key = root.getAttribute("data-aui-storage-key") || "aui-color-scheme";
    const stored = window.localStorage.getItem(key);
    const pref =
      stored === "light" || stored === "dark" || stored === "system"
        ? stored
        : root.getAttribute("data-aui-theme") || "system";
    const dark =
      pref === "dark" ||
      (pref === "system" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    root.setAttribute("data-aui-theme", pref);
    root.setAttribute("data-aui-resolved-theme", dark ? "dark" : "light");
  } catch {
    // Storage or matchMedia unavailable; CSS @media fallback handles first paint.
  }
})();
