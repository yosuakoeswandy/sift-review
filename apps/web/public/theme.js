// Set the theme before the first paint. Keep in step with src/lib/theme.ts.
(function () {
  var choice = null;
  try {
    choice = localStorage.getItem("sift-theme");
  } catch {
    // Storage is blocked; follow the system.
  }
  var dark =
    choice === "dark" || (choice !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
})();
