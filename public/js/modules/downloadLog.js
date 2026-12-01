// downloadLog.js — persistent download success/failure log with retry support
import { showToast, Filesystem } from "../utils/index.js";
import { t } from "../i18n/index.js";

const LOG_KEY = "mori_download_log";
const MAX_LOG = 100;

export function getDownloadLog() {
  try {
    const raw = localStorage.getItem(LOG_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (_) {
    return [];
  }
}

function saveDownloadLog(list) {
  try {
    localStorage.setItem(LOG_KEY, JSON.stringify(list.slice(0, MAX_LOG)));
  } catch (_) {}
  window.dispatchEvent(new CustomEvent("mori_download_log_updated"));
}

export function recordDownloadAttempt(rec) {
  if (!rec) return;
  const list = getDownloadLog();
  list.unshift({
    id: `dlr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    ts: Date.now(),
    title: String(rec.title || "Media").slice(0, 200),
    url: String(rec.url || ""),
    fileUrl: String(rec.fileUrl || ""),
    type: String(rec.type || ""),
    sourceUrl: String(rec.sourceUrl || ""),
    success: !!rec.success,
    skipped: !!rec.skipped,
    skipReason: rec.skipReason ? String(rec.skipReason).slice(0, 40) : "",
    error: rec.error ? String(rec.error).slice(0, 300) : "",
    path: rec.path ? String(rec.path) : "",
    size: Number(rec.size) > 0 ? Number(rec.size) : 0,
  });
  saveDownloadLog(list);
}

// Keep log paths valid after a Gallery rename — stale paths would make
// fileStillExists fail and silently break duplicate detection.
export function updateDownloadLogPaths(oldPath, newPath) {
  try {
    const op = String(oldPath || "").toLowerCase();
    const on = baseName(oldPath).toLowerCase();
    const list = getDownloadLog();
    let changed = false;
    for (const r of list) {
      const p = String(r.path || "").toLowerCase();
      const base = baseName(r.path).toLowerCase();
      if (p && (p === op || (on && base === on))) {
        r.path = String(newPath || r.path);
        changed = true;
      }
    }
    if (changed) saveDownloadLog(list);
  } catch (_) {}
}

export function clearDownloadLog() {
  saveDownloadLog([]);
}

// ---------- Duplicate downloaded-file detection ----------
// Matches by normalized source page URL + media category, then verifies
// the previously saved file still exists on device.

const TRACKING_PARAMS = /^(utm_|fbclid|gclid|igshid|si$|feature$|m$|t$|app$)/i;

export function normalizeSourceUrl(u) {
  try {
    const raw = String(u || "");
    const url = new URL(raw.startsWith("http") ? raw : "https://" + raw);
    const host = url.hostname.replace(/^(www|m|music)\./, "");

    // Canonicalize every YouTube URL form to watch?v=ID so the same video
    // matches regardless of how the link was pasted (youtu.be, shorts,
    // live, embed, music.youtube.com, extra tracking params).
    if (host === "youtu.be") {
      const id = url.pathname.split("/")[1] || "";
      if (/^[A-Za-z0-9_-]{11}$/.test(id)) return `youtube.com/watch?v=${id}`;
    }
    if (host === "youtube.com" || host === "youtube-nocookie.com") {
      let id = url.searchParams.get("v") || "";
      if (!id) {
        const m = url.pathname.match(
          /^\/(shorts|live|embed|v)\/([A-Za-z0-9_-]{11})/,
        );
        if (m) id = m[2];
      }
      if (/^[A-Za-z0-9_-]{11}$/.test(id)) return `youtube.com/watch?v=${id}`;
    }

    for (const k of [...url.searchParams.keys()]) {
      if (TRACKING_PARAMS.test(k) || k === "list" || k === "index") {
        url.searchParams.delete(k);
      }
    }
    url.hash = "";
    return url.toString().replace(/\/$/, "").toLowerCase();
  } catch (_) {
    return String(u || "")
      .split("#")[0]
      .replace(/[?&](utm_[^&]*|fbclid=[^&]*|gclid=[^&]*|igshid=[^&]*)/g, "")
      .replace(/\/+$/, "")
      .toLowerCase();
  }
}

function mediaCategory(typeStr, urlStr) {
  const s = `${typeStr || ""} ${urlStr || ""}`;
  if (/mp3|audio|m4a|wav|flac|aac|opus|weba|128k|48k/i.test(s)) return "audio";
  if (/pdf/i.test(s)) return "doc";
  if (/jpe?g|png|webp|gif|bmp|avif|image|photo/i.test(s)) return "image";
  if (/docx?|txt|slides?|excel|xlsx?/i.test(s)) return "doc";
  return "video";
}

function normName(s) {
  return String(s || "")
    .replace(/\.[a-z0-9]{2,5}$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "")
    .trim();
}

function baseName(p) {
  return String(p || "").split(/[\\/]/).pop() || "";
}

// Does a stored record refer to the same item title?
function nameMatches(candidate, itemTitle) {
  const want = normName(itemTitle);
  if (!want) return false;
  const names = [
    candidate.name,
    candidate.title,
    baseName(candidate.path),
    baseName(candidate.uri),
  ];
  return names.some((n) => {
    const got = normName(n);
    return got && (got === want || got.endsWith(want) || want.endsWith(got));
  });
}

// Stat a stored path (any recorded format) — returns the stat object or null.
async function statStoredPath(raw) {
  try {
    const s = String(raw || "");
    if (!s || s.startsWith("content://")) return null;
    const FS = window.Capacitor?.Plugins?.Filesystem || Filesystem;
    if (!FS?.stat) return null;
    let clean = s
      .replace(/^file:\/\//, "")
      .replace(/^.*\/storage\/emulated\/0\//, "")
      .replace(/^storage\/emulated\/0\//, "")
      .replace(/^\//, "");
    const variants = [clean];
    if (!/^download\//i.test(clean)) variants.push("Download/" + clean);
    variants.push(clean.replace(/^download\//i, ""));
    for (const d of ["EXTERNAL_STORAGE", "EXTERNAL", "DOCUMENTS"]) {
      for (const v of variants) {
        const hit = await FS.stat({ path: v, directory: d }).catch(
          () => null,
        );
        if (hit) return hit;
      }
    }
    const hit2 = await FS.stat({ path: clean }).catch(() => null);
    if (hit2) return hit2;
    return await FS.stat({
      path: "/storage/emulated/0/" + clean,
    }).catch(() => null);
  } catch (_) {
    return null;
  }
}

// Byte size of a stored path, or 0 when it can't be determined.
export async function getStoredFileSize(path) {
  const st = await statStoredPath(path);
  const n = Number(st?.size);
  return n > 0 ? n : 0;
}

async function fileStillExists(path) {
  try {
    const raw = String(path || "");
    if (!raw) return false;
    // content:// URIs can't be stat'ed — assume the file is still there
    if (raw.startsWith("content://")) return true;
    const FS = window.Capacitor?.Plugins?.Filesystem || Filesystem;
    if (!FS?.stat) return true; // can't verify -> assume exists
    return !!(await statStoredPath(raw));
  } catch (_) {
    return true;
  }
}

// Content-Length of a remote media URL via a 1-byte range request.
async function fetchContentLength(url) {
  try {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 8000);
    const r = await fetch(url, {
      method: "GET",
      headers: { Range: "bytes=0-0" },
      signal: ctrl.signal,
    });
    clearTimeout(to);
    const m = String(r.headers.get("content-range") || "").match(/\/(\d+)\s*$/);
    if (m) return Number(m[1]);
    const cl = Number(r.headers.get("content-length")) || 0;
    return cl > 1 ? cl : 0;
  } catch (_) {
    return 0;
  }
}

// ---------- Whole-device media index ----------
// Scans the user-visible media folders once and caches {name,size,path}
// so duplicate checks can compare against EVERY file on the phone,
// not just files Mori itself downloaded.
const MEDIA_EXT_RE =
  /\.(mp4|m4v|mkv|webm|mov|avi|mpg|mpeg|3gp|ts|mp3|m4a|aac|wav|flac|ogg|opus|wma|jpg|jpeg|png|webp|gif|bmp|heic|heif|avif|pdf)$/i;
const SCAN_ROOTS = [
  "Download",
  "Download/Mori",
  "Pictures",
  "DCIM",
  "Movies",
  "Music",
  "Documents",
];
const INDEX_TTL_MS = 5 * 60 * 1000;
const INDEX_MAX_FILES = 4000;
const INDEX_MAX_DEPTH = 3;

let _mediaIndex = null;
let _mediaIndexTs = 0;

async function walkDir(FS, dirPath, depth, out) {
  if (depth > INDEX_MAX_DEPTH || out.length >= INDEX_MAX_FILES) return;
  const listing = await FS.readdir({
    path: dirPath,
    directory: "EXTERNAL_STORAGE",
  }).catch(() => null);
  if (!listing?.files) return;
  for (const f of listing.files) {
    if (out.length >= INDEX_MAX_FILES) return;
    const child = dirPath ? `${dirPath}/${f.name}` : f.name;
    if (f.type === "directory") {
      await walkDir(FS, child, depth + 1, out);
    } else if (MEDIA_EXT_RE.test(f.name)) {
      let size = 0;
      const st = await FS.stat({
        path: child,
        directory: "EXTERNAL_STORAGE",
      }).catch(() => null);
      size = Number(st?.size) || 0;
      out.push({ name: f.name, path: child, size });
    }
  }
}

export async function getLocalMediaIndex(force = false) {
  if (_mediaIndex && !force && Date.now() - _mediaIndexTs < INDEX_TTL_MS) {
    return _mediaIndex;
  }
  const FS = window.Capacitor?.Plugins?.Filesystem || Filesystem;
  const out = [];
  if (FS?.readdir) {
    for (const root of SCAN_ROOTS) {
      await walkDir(FS, root, 0, out);
      if (out.length >= INDEX_MAX_FILES) break;
    }
  }
  _mediaIndex = out;
  _mediaIndexTs = Date.now();
  return out;
}

// Invalidate after our own downloads/deletes so the index stays fresh.
export function invalidateMediaIndex() {
  _mediaIndexTs = 0;
}

// Returns { name, path } of an already-downloaded copy, or null.
// itemTitle (optional) makes matching per-item accurate: the stored file's
// name/title must match, so multi-item pages don't produce false positives.
export async function findDownloadedDuplicate(sourceUrl, type, itemTitle, urlHint) {
  const src = normalizeSourceUrl(sourceUrl);
  if (!src) return null;
  const cat = mediaCategory(type, urlHint);
  const wantTitle = itemTitle ? normName(itemTitle) : "";

  const candidates = [];
  // 1. Successful entries in the download log
  for (const r of getDownloadLog()) {
    if (r.success && normalizeSourceUrl(r.sourceUrl || r.url) === src) {
      if (mediaCategory(r.type, r.fileUrl || r.url) === cat) {
        candidates.push({ name: r.title, title: r.title, path: r.path });
      }
    }
  }
  // 2. History records with local files for the same page
  try {
    const hist = JSON.parse(localStorage.getItem("mori_history") || "[]");
    for (const h of hist) {
      const pageUrls = [h.url, h.pageUrl, h.sourceUrl, h.link].filter(Boolean);
      if (!pageUrls.some((u) => normalizeSourceUrl(u) === src)) continue;
      const files = [
        ...(Array.isArray(h.localFiles) ? h.localFiles : []),
        ...(h.localUri ? [{ path: h.localUri, name: h.localUri }] : []),
      ];
      for (const f of files) {
        candidates.push({
          name: f.name || f.title || "file",
          title: f.title || f.name,
          path: f.path || f.uri || "",
          uri: f.uri || "",
        });
      }
    }
  } catch (_) {}

  // Per-item mode: require a name match so different items on the same
  // page (slides, playlists, photo sets) are never confused.
  const pool = wantTitle
    ? candidates.filter((c) => nameMatches(c, itemTitle))
    : candidates;

  for (const c of pool) {
    if (!c.path || (await fileStillExists(c.path))) {
      return { name: c.name || "file", path: c.path || "" };
    }
  }

  // Size-fingerprint pass: share links get regenerated constantly, so the
  // page URL often differs for the same video. Compare the remote file's
  // content length against sizes recorded for previous successful
  // downloads of the same media category (+ title match when known).
  if (urlHint) {
    const len = await fetchContentLength(urlHint);
    if (len > 0) {
      for (const r of getDownloadLog()) {
        if (!r.success || !r.size || Number(r.size) !== len) continue;
        if (mediaCategory(r.type, r.fileUrl || r.url) !== cat) continue;
        if (
          wantTitle &&
          !nameMatches(
            { name: r.title, title: r.title, path: r.path },
            itemTitle,
          )
        )
          continue;
        if (!r.path || (await fileStillExists(r.path))) {
          return { name: r.title || "file", path: r.path || "", via: "size" };
        }
      }
      // Same size check against the whole-device index — catches files
      // that were renamed (name no longer matches the title) or never
      // recorded by Mori. Exact byte-size match is a strong signal.
      try {
        const idx = await getLocalMediaIndex();
        for (const strict of wantTitle ? [true, false] : [false]) {
          for (const f of idx) {
            if (!(f.size > 0) || f.size !== len) continue;
            if (mediaCategory("", f.name) !== cat) continue;
            if (strict) {
              const fn = normName(f.name);
              if (
                !(
                  fn &&
                  (fn === wantTitle ||
                    fn.endsWith(wantTitle) ||
                    wantTitle.endsWith(fn))
                )
              )
                continue;
            }
            return { name: f.name, path: f.path, via: "device-size" };
          }
        }
      } catch (_) {}
    }
  }

  // Whole-device pass: compare the item title against EVERY media file
  // on the phone (Download, DCIM, Pictures, Movies...). Catches files
  // that were never recorded in Mori's log/history at all.
  if (wantTitle && wantTitle.replace(/[^a-z0-9\u4e00-\u9fff]/g, "").length >= 4) {
    try {
      const idx = await getLocalMediaIndex();
      for (const f of idx) {
        const fn = normName(f.name);
        if (
          fn &&
          fn.length >= 4 &&
          (fn === wantTitle ||
            fn.endsWith(wantTitle) ||
            wantTitle.endsWith(fn))
        ) {
          return { name: f.name, path: f.path, via: "device" };
        }
      }
    } catch (_) {}
  }
  return null;
}

// Post-download safety net: the file was already saved — if an earlier
// successful record has the same byte size (+ matching title when given)
// and its file still exists, the new copy is a duplicate.
export async function findDuplicateByFingerprint(
  sizeBytes,
  type,
  title,
  excludePath,
) {
  const n = Number(sizeBytes);
  if (!(n > 0)) return null;
  const cat = mediaCategory(type, "");
  const want = normName(title);
  const recs = getDownloadLog().filter(
    (r) =>
      r.success &&
      Number(r.size) === n &&
      mediaCategory(r.type, r.fileUrl || r.url) === cat,
  );
  for (const strict of want ? [true, false] : [false]) {
    for (const r of recs) {
      if (excludePath && r.path && r.path === excludePath) continue;
      if (
        strict &&
        !nameMatches({ name: r.title, title: r.title, path: r.path }, title)
      )
        continue;
      if (!r.path || (await fileStillExists(r.path))) return r;
    }
  }

  // Whole-device pass: identical byte size anywhere on the phone is a
  // near-certain duplicate (exact-size collisions across different media
  // are extremely rare). Title match preferred, size+category accepted.
  try {
    const idx = await getLocalMediaIndex();
    for (const strict of want ? [true, false] : [false]) {
      for (const f of idx) {
        if (!(f.size > 0) || f.size !== n) continue;
        if (mediaCategory("", f.name) !== cat) continue;
        if (excludePath && f.path === excludePath) continue;
        if (strict) {
          const fn = normName(f.name);
          const wt = normName(title);
          if (
            !(fn && wt && (fn === wt || fn.endsWith(wt) || wt.endsWith(fn)))
          )
            continue;
        }
        return { name: f.name, title: f.name, path: f.path, via: "device" };
      }
    }
  } catch (_) {}
  return null;
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function platformLabel(sourceUrl) {
  const src = String(sourceUrl || "").toLowerCase();
  const map = [
    ["tiktok", "TikTok"],
    ["instagram", "Instagram"],
    ["youtube", "YouTube"],
    ["youtu.be", "YouTube"],
    ["twitter", "Twitter"],
    ["x.com", "Twitter"],
    ["facebook", "Facebook"],
    ["pinterest", "Pinterest"],
    ["douyin", "Douyin"],
    ["bilibili", "Bilibili"],
    ["b23.tv", "Bilibili"],
    ["spotify", "Spotify"],
    ["bandcamp", "Bandcamp"],
    ["pixiv", "Pixiv"],
    ["xiaohongshu", "RedNote"],
    ["rednote", "RedNote"],
    ["threads", "Threads"],
    ["reddit", "Reddit"],
    ["terabox", "TeraBox"],
    ["snapchat", "Snapchat"],
  ];
  for (const [k, v] of map) if (src.includes(k)) return v;
  return "Media";
}

function fmtTime(ts) {
  try {
    return new Date(ts).toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch (_) {
    return "";
  }
}

// Refresh network state, then re-scrape sourceUrl for fresh download links.
// Falls back to the stored file URL when re-scrape is unavailable/fails.
async function refreshAndResolve(rec) {
  // 1. Fresh connectivity check — fail fast if still offline
  try {
    await fetch("https://www.google.com/generate_204", {
      method: "HEAD",
      mode: "no-cors",
      cache: "no-store",
    });
  } catch (_) {}
  await new Promise((r) => setTimeout(r, 800));

  // 2. Try to re-scrape the source page for a fresh signed URL
  if (rec.sourceUrl) {
    try {
      const { analyzeUrlSilent } = await import("./batchManager.js");
      const data = await analyzeUrlSilent(rec.sourceUrl, "auto");
      const downloads =
        data?.result?.downloads || data?.result?.media || data?.downloads || [];
      if (Array.isArray(downloads) && downloads.length) {
        const wantType = String(rec.type || "").toLowerCase();
        let pick = downloads.find(
          (d) =>
            d?.url &&
            (!wantType ||
              String(d.type || "").toLowerCase().includes(wantType.slice(0, 4)) ||
              wantType.includes(String(d.type || "").toLowerCase().slice(0, 4))),
        );
        if (!pick) pick = downloads.find((d) => d?.url);
        if (pick?.url) return { url: pick.url, fresh: true };
      }
      // Some scrapers put a single url on result
      const single = data?.result?.url || data?.result?.downloadUrl;
      if (single) return { url: single, fresh: true };
    } catch (e) {
      console.warn("[Mori] Retry re-scrape failed, using stored URL:", e);
    }
  }
  return { url: rec.fileUrl || rec.url, fresh: false };
}

export async function retryDownloadRecord(rec) {
  if (!rec || rec.success) return { success: false, error: "Not retryable" };
  const { startNativeDownload } = await import("../ui/nativeDownload.js");
  const resolved = await refreshAndResolve(rec);
  if (!resolved.url) {
    showToast(t("dl-retry-no-url") || "No download URL to retry");
    return { success: false, error: "No URL" };
  }
  const res = await startNativeDownload(
    resolved.url,
    rec.type,
    rec.title,
    null,
    rec.sourceUrl || rec.url,
    true,
    {},
  );
  // Update the log record with the new outcome
  const list = getDownloadLog();
  const idx = list.findIndex((r) => r.id === rec.id);
  if (idx !== -1) {
    list[idx] = {
      ...rec,
      ts: Date.now(),
      fileUrl: resolved.url,
      success: !!res?.success,
      error: res?.success ? "" : res?.error || "Failed",
      path: res?.path || "",
    };
    saveDownloadLog(list);
  }
  return res;
}

export async function retryAllFailed() {
  const failed = getDownloadLog().filter((r) => !r.success);
  if (!failed.length) {
    showToast(t("dl-no-failed") || "No failed downloads");
    return { done: 0 };
  }
  let done = 0;
  for (const rec of failed) {
    try {
      const res = await retryDownloadRecord(rec);
      if (res?.success) done++;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 1200));
  }
  showToast(
    t("dl-retry-all-done", { count: done }) || `Retried, ${done} succeeded`,
  );
  return { done };
}

// True if a log record corresponds to an existing history item — those are
// already surfaced as status badges on history cards, so the standalone
// log list only keeps orphans (mostly failures with no history entry).
function logRecordInHistory(r, histSrcs, histTitles) {
  const src = r.sourceUrl ? normalizeSourceUrl(r.sourceUrl) : "";
  if (src && histSrcs.has(src)) return true;
  const tk = String(r.title || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
  return !!(tk && histTitles.has(tk));
}

function historyIndexSets() {
  const srcs = new Set();
  const titles = new Set();
  try {
    const hist = JSON.parse(localStorage.getItem("mori_history") || "[]");
    const addTitle = (s) => {
      const tk = String(s || "")
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim();
      if (tk) titles.add(tk);
    };
    for (const h of hist) {
      for (const u of [h.url, h.sourceUrl, h.pageUrl, h.link]) {
        if (u) {
          const n = normalizeSourceUrl(u);
          if (n) srcs.add(n);
        }
      }
      addTitle(h.title);
      for (const f of h.localFiles || []) addTitle(f.title || f.name);
    }
  } catch (_) {}
  return { srcs, titles };
}

export function renderDownloadLog() {
  const section = document.getElementById("downloadLogSection");
  if (!section) return;
  const { srcs: histSrcs, titles: histTitles } = historyIndexSets();
  // Hide log rows already surfaced as history-card badges — EXCEPT
  // failures, which must stay visible so they keep their Retry button
  // and count toward "Retry All Failed".
  const log = getDownloadLog().filter(
    (r) =>
      !logRecordInHistory(r, histSrcs, histTitles) ||
      (!r.success && !r.skipped),
  );
  const failedCount = log.filter((r) => !r.success).length;

  if (!log.length) {
    section.innerHTML = "";
    section.classList.add("hidden");
    return;
  }
  section.classList.remove("hidden");

  const normTitleKey = (s) =>
    String(s || "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  // Group records by page identity + title so MP4+MP3 pairs, retries and
  // repeated attempts of the same item collapse into a single row.
  // r.url is the media file URL (unique per format) — only use it as a
  // last resort; prefer sourceUrl, then fall back to title-only grouping.
  const groups = new Map();
  for (const r of log.slice(0, 60)) {
    const titleKey = normTitleKey(r.title);
    const srcKey = r.sourceUrl ? normalizeSourceUrl(r.sourceUrl) : "";
    const key = srcKey ? srcKey + "|" + titleKey : "title:" + titleKey;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }

  const itemsHtml = [...groups.values()]
    .slice(0, 30)
    .map((recs) => {
      const r = recs[0]; // newest first — show latest outcome
      const cls = r.skipped ? "skip" : r.success ? "ok" : "fail";
      const icon = r.skipped
        ? '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M16.59 7.58L10 14.17l-3.59-3.58L5 12l5 5 8-8zM12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2z"/></svg>'
        : r.success
          ? '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>'
          : '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg>';
      const chip = r.skipped
        ? `<span class="dl-log-status skip">${escapeHtml(t("dl-status-skipped") || "Skipped")}</span>`
        : r.success
          ? `<span class="dl-log-status ok">${escapeHtml(t("dl-status-success") || "Success")}</span>`
          : `<span class="dl-log-status fail">${escapeHtml(t("dl-status-failed") || "Failed")}</span>`;
      const countBadge =
        recs.length > 1
          ? ` <span class="dl-log-count-badge">×${recs.length}</span>`
          : "";
      const errText = !r.success && !r.skipped ? r.error : "";
      const showRetry = !r.success && !r.skipped;
      return `
      <div class="dl-log-item ${cls}" data-id="${escapeHtml(r.id)}">
        <span class="dl-log-icon">${icon}</span>
        <div class="dl-log-info">
          <div class="dl-log-title" title="${escapeHtml(r.title)}">${escapeHtml(r.title)}${countBadge}</div>
          <div class="dl-log-meta">${chip} · ${escapeHtml(platformLabel(r.sourceUrl || r.url))} · ${escapeHtml(fmtTime(r.ts))}${errText ? ` · <span class="dl-log-err">${escapeHtml(errText)}</span>` : ""}</div>
        </div>
        ${showRetry ? `<button type="button" class="dl-log-retry" data-retry="${escapeHtml(r.id)}">${escapeHtml(t("dl-retry") || "Retry")}</button>` : ""}
      </div>`;
    })
    .join("");

  section.innerHTML = `
    <div class="dl-log-head">
      <span class="dl-log-title-head">${escapeHtml(t("dl-log-title") || "Download Log")}</span>
      <span class="dl-log-count">${log.length}</span>
      <div class="dl-log-actions">
        ${failedCount ? `<button type="button" class="dl-log-btn" id="dlRetryAllBtn">${escapeHtml(t("dl-retry-all") || "Retry All Failed")} (${failedCount})</button>` : ""}
        <button type="button" class="dl-log-btn ghost" id="dlLogClearBtn">${escapeHtml(t("dl-log-clear") || "Clear")}</button>
      </div>
    </div>
    <div class="dl-log-list">${itemsHtml}</div>`;

  section.querySelector("#dlLogClearBtn")?.addEventListener("click", () => {
    clearDownloadLog();
  });
  section.querySelector("#dlRetryAllBtn")?.addEventListener("click", () => {
    retryAllFailed();
  });
  section.querySelectorAll("[data-retry]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-retry");
      const rec = getDownloadLog().find((r) => r.id === id);
      if (!rec) return;
      btn.disabled = true;
      btn.textContent = t("dl-retrying") || "Retrying…";
      await retryDownloadRecord(rec);
    });
  });
}

let _inited = false;
export function initDownloadLog() {
  if (_inited) return;
  _inited = true;
  renderDownloadLog();
  window.addEventListener("mori_download_log_updated", () => {
    const hp = document.getElementById("historyPage");
    if (hp && !hp.classList.contains("hidden")) renderDownloadLog();
  });
  // Re-render when user opens the History tab
  document.addEventListener(
    "click",
    (e) => {
      const nav = e.target.closest?.('.nav-item[data-page="history"]');
      if (nav) setTimeout(renderDownloadLog, 60);
    },
    true,
  );
}
