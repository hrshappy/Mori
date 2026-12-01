// parseMode.js — unified parse-method selector shared by single & batch modes.
// Values: "auto" | "server1" | "server2" | "wm" (Douyin official
// watermark) | "default" (Douyin standard scraper only).

const KEY = "mori_parse_mode";
const LEGACY_KEY = "mori_batch_parse_mode";

export function getParseMode() {
  return (
    localStorage.getItem(KEY) ||
    localStorage.getItem(LEGACY_KEY) ||
    "auto"
  );
}

export function setParseMode(mode) {
  localStorage.setItem(KEY, mode);
  // keep legacy key in sync so older code paths keep working
  localStorage.setItem(LEGACY_KEY, mode);
}

// Map a parse mode to the preferServer argument used by scrapers.
export function modeToPreferServer(mode) {
  if (mode === "server1" || mode === "server2" || mode === "newpipe")
    return mode;
  return localStorage.getItem("mori_prefer_server") || "auto";
}

export function detectParsePlatform(url) {
  const u = String(url || "").toLowerCase();
  if (!u) return "";
  if (u.includes("douyin.com") || u.includes("iesdouyin.com"))
    return "douyin";
  if (
    u.includes("youtube.com") ||
    u.includes("youtu.be") ||
    u.includes("music.youtube.com")
  )
    return "youtube";
  if (
    u.includes("tiktok.com") ||
    u.includes("vt.tiktok.com") ||
    u.includes("vm.tiktok.com")
  )
    return "tiktok";
  if (u.includes("instagram.com") || u.includes("instagr.am"))
    return "instagram";
  if (u.includes("twitter.com") || /(^|[/.])x\.com/.test(u) || u.includes("fxtwitter.com"))
    return "twitter";
  if (u.includes("spotify.com")) return "spotify";
  return "other";
}

// Options shown for a platform. Dual-backend platforms get server1/server2;
// Douyin gets the official-watermark / default methods.
export function parseModeOptions(platform) {
  switch (platform) {
    case "douyin":
      // Douyin always uses the combined resolver (watermark + standard)
      // — no user-selectable method needed.
      return [["auto", "Auto"]];
    case "youtube":
      return [
        ["auto", "Auto"],
        ["server1", "Server 1"],
        ["server2", "Server 2"],
        ["newpipe", "NewPipe"],
      ];
    case "tiktok":
    case "instagram":
    case "twitter":
    case "spotify":
      return [
        ["auto", "Auto"],
        ["server1", "Server 1"],
        ["server2", "Server 2"],
      ];
    default:
      return [["auto", "Auto"]];
  }
}

function activeInputValue(isBatch) {
  const el = isBatch
    ? document.getElementById("batchUrlInput")
    : document.getElementById("urlInput");
  return el ? el.value : "";
}

// Rebuild the selector options for the platform of the current input and
// show/hide it (hidden when the platform has only "Auto").
export function refreshParseModeSelect(isBatch) {
  const sel = document.getElementById("parseModeSelect");
  if (!sel) return;
  const raw = activeInputValue(!!isBatch);
  // Batch input may contain many URLs — use the first one for platform detect
  const firstUrl = String(raw).split(/\s+/).find((s) => /^https?:\/\//i.test(s)) || "";
  const platform = detectParsePlatform(firstUrl || raw);
  const opts = parseModeOptions(platform);
  const cur = getParseMode();
  const valid = opts.some(([v]) => v === cur) ? cur : "auto";

  sel.innerHTML = opts
    .map(
      ([v, label]) =>
        `<option value="${v}"${v === valid ? " selected" : ""}>${label}</option>`,
    )
    .join("");
  sel.dataset.platform = platform;
  // Batch mode: selector only appears after the first analysis completes
  const batchReady = !isBatch || !!window._moriBatchParsed;
  sel.classList.toggle("hidden", opts.length <= 1 || !batchReady);
}

export function initParseModeSelect(isBatchGetter) {
  const sel = document.getElementById("parseModeSelect");
  if (!sel) return;
  sel.addEventListener("change", () => {
    setParseMode(sel.value);
    // In batch mode, once results are on screen a method change should
    // re-run the analysis so the new method actually takes effect.
    try {
      const isBatch = isBatchGetter ? isBatchGetter() : false;
      const allBtn = document.getElementById("batchDownloadAllBtn");
      const analyzing = !!window._moriBatchAnalyzing;
      if (isBatch && allBtn && !allBtn.classList.contains("hidden") && !analyzing) {
        const dlBtn = document.getElementById("downloadBtn");
        dlBtn?.click();
      }
    } catch (_) {}
  });
  const refresh = () => refreshParseModeSelect(isBatchGetter ? isBatchGetter() : false);
  for (const id of ["urlInput", "batchUrlInput"]) {
    const el = document.getElementById(id);
    el?.addEventListener("input", refresh);
    el?.addEventListener("paste", () => setTimeout(refresh, 0));
  }
  refresh();
}
