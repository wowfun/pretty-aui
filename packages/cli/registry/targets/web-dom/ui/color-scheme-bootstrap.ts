// Classic blocking theme bootstrap (zero import/export so it loads via <script src="..."> under script-src 'self').
(() => {
  try {
    const root = document.documentElement;
    const key = root.getAttribute("data-aui-storage-key") || "aui-color-scheme";
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(key);
    } catch {
      /* Continue with the document preference. */
    }
    const pref =
      stored === "light" ||
      stored === "dark" ||
      stored === "system" ||
      stored === "host"
        ? stored
        : root.getAttribute("data-aui-theme") || "system";
    let resolved = pref;
    if (pref === "host") {
      const attribute =
        root.getAttribute("data-aui-resolved-theme") ??
        root.dataset["theme"] ??
        root.dataset["colorScheme"];
      if (attribute === "light" || attribute === "dark") resolved = attribute;
      else if (root.matches(".dark, .theme-dark")) resolved = "dark";
      else if (root.matches(".light, .theme-light")) resolved = "light";
      else resolved = window.getComputedStyle(root).colorScheme;
    }
    const dark =
      resolved === "dark" ||
      (resolved !== "light" &&
        window.matchMedia?.("(prefers-color-scheme: dark)").matches);
    root.setAttribute("data-aui-theme", pref);
    root.setAttribute("data-aui-resolved-theme", dark ? "dark" : "light");
  } catch {
    // Storage or matchMedia unavailable; CSS @media fallback handles first paint.
  }
})();
