(function () {
  try {
    var raw = localStorage.getItem("trieduos.theme");
    var t = raw ? String(raw).trim().toLowerCase() : "";
    if (t === "eyecare" || t === "eye-care") {
      t = "light";
      localStorage.setItem("trieduos.theme", "light");
    } else if (t !== "light" && t !== "dark") {
      t =
        window.matchMedia &&
        window.matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light";
    }
    document.documentElement.dataset.theme = t;
    document.documentElement.classList.toggle("dark", t === "dark");

    var rawDensity = localStorage.getItem("trieduos.density");
    var d = rawDensity ? String(rawDensity).trim().toLowerCase() : "";
    if (d === "calm" || d === "compact") {
      document.documentElement.dataset.density = d;
    } else {
      delete document.documentElement.dataset.density;
    }
  } catch (e) {
    document.documentElement.dataset.theme = "light";
  }
})();
