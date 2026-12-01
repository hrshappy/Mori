// Mori Scraper Engine Runtime Loader
// GNU General Public License v3.0 — (C) 2026 coflyn.

import * as utils from "../utils/index.js";
import * as urlUtils from "../utils/urlUtils.js";
import * as core from "../modules/core.js";
import { scraperFetch } from "./httpHelper.js";

export * from "./httpHelper.js";

// Expose deps to the bundled IIFE core
window.__moriDeps = { utils, urlUtils, core };

let _corePromise = null;

async function fetchBundleText() {
  const urls = [
    "js/scrapers/bundle.js",
    "/js/scrapers/bundle.js",
    "./js/scrapers/bundle.js",
    "file:///android_asset/public/js/scrapers/bundle.js",
  ];
  for (const u of urls) {
    try {
      const res = await fetch(u);
      if (res.ok) return res.text();
    } catch (_) {}
  }
  // XHR fallback (Android WebView edge cases)
  if (typeof XMLHttpRequest !== "undefined") {
    for (const u of urls) {
      const text = await new Promise((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open("GET", u, true);
        xhr.onload = () => (xhr.status === 200 || (xhr.status === 0 && xhr.responseText)) ? resolve(xhr.responseText) : resolve(null);
        xhr.onerror = () => resolve(null);
        xhr.send();
      });
      if (text) return text;
    }
  }
  throw new Error("[Mori] Could not load scrapers/bundle.js");
}

async function loadCoreScrapers() {
  if (_corePromise) return _corePromise;
  _corePromise = (async () => {
    try {
      const scriptText = await fetchBundleText();
      const fn = new Function(
        scriptText +
          "\nreturn typeof __MoriCoreScrapers !== 'undefined' ? __MoriCoreScrapers : (typeof window !== 'undefined' ? window.__MoriCoreScrapers : null);"
      );
      const mod = fn();

      if (!mod) throw new Error("[Mori] Failed to instantiate core scraper modules.");

      window.__MoriCoreScrapers = mod;
      return mod;
    } catch (e) {
      console.error("[Mori] Fatal init error:", e);
      if (typeof window.showFatalErrorModal === "function") {
        window.showFatalErrorModal(e.message || String(e));
      }
      throw e;
    }
  })();
  return _corePromise;
}

export async function scrapeTikTok(...args) { return (await loadCoreScrapers()).scrapeTikTok(...args); }
export function setTikTokSource(...args) { loadCoreScrapers().then((m) => m.setTikTokSource(...args)); }

// Cobalt fallback for YouTube — the bundled ytmp3.gg / ytmp3.mobi backends
// are frequently down; public cobalt instances still resolve YouTube URLs.
const COBALT_YT_INSTANCES = ["https://co.otomir23.me"];

async function cobaltYouTube(ytUrl, mode) {
  for (const inst of COBALT_YT_INSTANCES) {
    try {
      const res = await scraperFetch(
        {
          url: inst + "/",
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          data: JSON.stringify({
            url: ytUrl,
            downloadMode: mode,
            ...(mode === "auto" ? { videoQuality: "1080" } : {}),
          }),
          rawResponse: true,
        },
        "Cobalt YouTube",
      );
      let dd = res?.data ?? res;
      if (typeof dd === "string") {
        try {
          dd = JSON.parse(dd);
        } catch (_) {
          continue;
        }
      }
      const dl = dd?.url;
      if ((dd?.status === "tunnel" || dd?.status === "redirect") && dl) {
        return dl;
      }
    } catch (_) {}
  }
  return null;
}

// InnerTube resolver (NewPipe-style): talks to YouTube's own player API
// with an Android client context — no third-party service needed.
const INNERTUBE_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
const INNERTUBE_CLIENTS = [
  {
    clientName: "ANDROID",
    clientVersion: "20.10.38",
    androidSdkVersion: 30,
    userAgent:
      "com.google.android.youtube/20.10.38 (Linux; U; Android 11) gzip",
  },
  {
    clientName: "IOS",
    clientVersion: "20.10.4",
    deviceModel: "iPhone16,2",
    userAgent:
      "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)",
  },
  {
    clientName: "TVHTML5",
    clientVersion: "7.20241201",
    userAgent:
      "Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version",
  },
  {
    clientName: "MWEB",
    clientVersion: "2.20241201",
    userAgent:
      "Mozilla/5.0 (Linux; Android 11; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36",
  },
  {
    clientName: "WEB",
    clientVersion: "2.20241201",
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
  },
  {
    clientName: "ANDROID_VR",
    clientVersion: "1.65.10",
    androidSdkVersion: 32,
    userAgent:
      "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L) gzip",
  },
  {
    clientName: "TVHTML5_SIMPLY_EMBEDDED_PLAYER",
    clientVersion: "2.0",
    userAgent:
      "Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version",
  },
];

function buildDownloadsFromStreamData(sd) {
  const downloads = [];
  // Progressive formats (audio+video muxed) — directly playable
  for (const f of sd.formats || []) {
    if (!f.url) continue;
    const h = f.height || 0;
    downloads.push({
      type: h ? `MP4 ${h}p` : "MP4",
      url: f.url,
    });
  }
  // Best audio-only adaptive format (m4a) labelled MP3
  const audioF = (sd.adaptiveFormats || [])
    .filter((f) => f.url && String(f.mimeType || "").startsWith("audio/"))
    .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
  if (audioF) downloads.push({ type: "MP3", url: audioF.url });
  // Best HD video-only adaptive (no audio track) as an extra option
  const vidF = (sd.adaptiveFormats || [])
    .filter(
      (f) =>
        f.url &&
        String(f.mimeType || "").startsWith("video/") &&
        (f.height || 0) >= 720,
    )
    .sort((a, b) => (b.height || 0) - (a.height || 0))[0];
  if (vidF && downloads.length && !downloads.some((d) => d.url === vidF.url)) {
    downloads.push({ type: `MP4 ${vidF.height}p (no audio)`, url: vidF.url });
  }
  return downloads;
}

// Collect NewPipe-style playability errors so we can explain failures
function describePlayability(dd) {
  const ps = dd?.playabilityStatus;
  if (!ps) return null;
  const status = ps.status || "UNKNOWN";
  const reason =
    ps.reason ||
    ps.errorScreen?.playerErrorMessageSubtitle?.simpleText ||
    ps.errorScreen?.subreason?.simpleText ||
    "";
  return { status, reason };
}

async function innerTubeAttempt(videoId, client, host) {
  const res = await scraperFetch(
    {
      url: `https://${host}/youtubei/v1/player?key=${INNERTUBE_KEY}&prettyPrint=false`,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": client.userAgent,
        Accept: "application/json",
      },
      data: JSON.stringify({
        context: {
          client: { ...client, hl: "en", gl: "US" },
          // NewPipe-style playback hints that relax some checks
          playbackContext: { contentPlaybackContext: {} },
        },
        videoId,
      }),
      rawResponse: true,
    },
    `YouTube InnerTube ${client.clientName}@${host}`,
  );
  let dd = res?.data ?? res;
  if (typeof dd === "string") {
    try {
      dd = JSON.parse(dd);
    } catch (_) {
      return { ok: false, reason: "bad json" };
    }
  }
  if (dd?.playabilityStatus?.status !== "OK") {
    return { ok: false, info: describePlayability(dd) };
  }
  const downloads = buildDownloadsFromStreamData(dd?.streamingData);
  if (!downloads.length) return { ok: false, reason: "no streams" };
  const vd = dd?.videoDetails || {};
  const thumbs = vd?.thumbnail?.thumbnails || [];
  const thumb = [...thumbs].sort((a, b) => (b.width || 0) - (a.width || 0))[0]
    ?.url;
  return {
    ok: true,
    downloads,
    meta: {
      title: vd?.title || "",
      author: vd?.author || "",
      thumbnail: thumb || "",
    },
  };
}

async function youtubeInnerTube(videoId) {
  const failures = [];
  const tryClients = async (clients, host) => {
    for (const client of clients) {
      try {
        const r = await innerTubeAttempt(videoId, client, host);
        if (r.ok) return { downloads: r.downloads, meta: r.meta, failures };
        if (r.info)
          failures.push(
            `${client.clientName}: ${r.info.status}${r.info.reason ? " — " + r.info.reason : ""}`,
          );
        else failures.push(`${client.clientName}: ${r.reason || "failed"}`);
      } catch (e) {
        failures.push(`${client.clientName}: ${e?.message || "network error"}`);
      }
    }
    return null;
  };
  // Pass 1: all clients on www.youtube.com
  let hit = await tryClients(INNERTUBE_CLIENTS, "www.youtube.com");
  if (hit) return hit;
  // Pass 2: mobile clients on music.youtube.com (different bot-check bucket)
  hit = await tryClients(
    INNERTUBE_CLIENTS.filter((c) =>
      ["ANDROID", "IOS", "MWEB"].includes(c.clientName),
    ),
    "music.youtube.com",
  );
  return hit || { downloads: null, failures };
}

// ── NewPipe-style alternative frontends ──────────────────────────────
// Invidious / Piped public instances, like NewPipe's alternative
// services. Each returns { downloads, meta } or null.
const INVIDIOUS_INSTANCES = [
  "https://yewtu.be",
  "https://inv.nadeko.net",
  "https://invidious.nerdvpn.de",
  "https://iv.melmac.space",
];
const PIPED_INSTANCES = [
  "https://pipedapi.kavin.rocks",
  "https://pipedapi.adminforge.de",
  "https://api.piped.private.coffee",
];

function ytHeightLabel(f) {
  const h =
    f?.height ||
    Number(String(f?.qualityLabel || f?.quality || "").match(/(\d+)p/)?.[1]);
  return h ? `${h}p` : "";
}

async function invidiousYouTube(videoId, inst) {
  const res = await scraperFetch(
    {
      url: `${inst}/api/v1/videos/${videoId}`,
      headers: { Accept: "application/json" },
    },
    `Invidious ${inst}`,
  );
  let dd = res?.data ?? res;
  if (typeof dd === "string") {
    try {
      dd = JSON.parse(dd);
    } catch (_) {
      return null;
    }
  }
  if (!dd || dd.error || !(dd.formatStreams || dd.adaptiveFormats)) return null;

  const seen = new Set();
  const videos = [];
  const audios = [];
  // Muxed formats (audio+video) — directly playable
  for (const f of dd.formatStreams || []) {
    if (!f?.url || seen.has(f.url)) continue;
    seen.add(f.url);
    const h = ytHeightLabel(f);
    videos.push({ height: Number(h) || 0, item: { type: h ? `MP4 ${h}` : "MP4", url: f.url } });
  }
  for (const f of dd.adaptiveFormats || []) {
    if (!f?.url || seen.has(f.url)) continue;
    const mime = String(f.type || "");
    if (mime.startsWith("video/")) {
      seen.add(f.url);
      const h = ytHeightLabel(f);
      videos.push({
        height: Number(h) || 0,
        item: { type: `MP4 ${h || "?"}p (no audio)`, url: f.url },
      });
    } else if (mime.startsWith("audio/")) {
      audios.push({ bitrate: f.bitrate || 0, url: f.url });
    }
  }
  videos.sort((a, b) => b.height - a.height);
  audios.sort((a, b) => b.bitrate - a.bitrate);
  const downloads = videos.slice(0, 8).map((v) => v.item);
  if (audios[0]) downloads.push({ type: "MP3", url: audios[0].url });
  if (!downloads.length) return null;

  const thumbs = dd.videoThumbnails || [];
  const thumb = [...thumbs].sort((a, b) => (b.width || 0) - (a.width || 0))[0]
    ?.url;
  return {
    downloads,
    meta: {
      title: dd.title || "",
      author: dd.author || "",
      thumbnail: thumb || dd.thumbnailUrl || "",
    },
  };
}

async function pipedYouTube(videoId, inst) {
  const res = await scraperFetch(
    {
      url: `${inst}/streams/${videoId}`,
      headers: { Accept: "application/json" },
    },
    `Piped ${inst}`,
  );
  let dd = res?.data ?? res;
  if (typeof dd === "string") {
    try {
      dd = JSON.parse(dd);
    } catch (_) {
      return null;
    }
  }
  if (!dd || dd.error || !(dd.videoStreams || dd.audioStreams)) return null;

  const seen = new Set();
  const videos = [];
  const audios = [];
  for (const s of dd.videoStreams || []) {
    if (!s?.url || seen.has(s.url)) continue;
    seen.add(s.url);
    const h = ytHeightLabel(s);
    const noAudio = s.videoOnly ? " (no audio)" : "";
    videos.push({
      height: Number(h) || 0,
      item: { type: `MP4 ${h || "?"}p${noAudio}`, url: s.url },
    });
  }
  for (const s of dd.audioStreams || []) {
    if (!s?.url || seen.has(s.url)) continue;
    audios.push({ bitrate: s.bitrate || 0, url: s.url });
  }
  videos.sort((a, b) => b.height - a.height);
  audios.sort((a, b) => b.bitrate - a.bitrate);
  const downloads = videos.slice(0, 8).map((v) => v.item);
  if (audios[0]) downloads.push({ type: "MP3", url: audios[0].url });
  if (!downloads.length) return null;

  return {
    downloads,
    meta: {
      title: dd.title || "",
      author: dd.uploaderName || "",
      thumbnail: dd.thumbnailUrl || "",
    },
  };
}

// Race a list of instance attempts — first non-null wins.
async function firstOk(attempts) {
  try {
    return await Promise.any(
      attempts.map((p) => p.then((r) => (r ? r : Promise.reject(new Error("empty"))))),
    );
  } catch (_) {
    return null;
  }
}

const YT_ID_RE =
  /(?:v=|youtu\.be\/|shorts\/|live\/|embed\/|music\.youtube\.com\/watch\?v=)([A-Za-z0-9_-]{11})/;

// NewPipe parse method: InnerTube clients → Invidious → Piped → cobalt.
export async function scrapeYouTubeNewPipe(ytUrl) {
  const videoId = String(ytUrl || "").match(YT_ID_RE)?.[1];
  if (!videoId) {
    return { status: false, message: "Unsupported YouTube URL" };
  }
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
  let fallbackThumb = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  const failures = [];

  // 1. InnerTube (NewPipe's own approach) with metadata
  const it = await youtubeInnerTube(videoId);
  if (it?.downloads?.length) {
    const m = it.meta || {};
    return {
      status: true,
      result: {
        title: m.title || "YouTube Video",
        author: m.author || "",
        thumbnail: m.thumbnail || fallbackThumb,
        downloads: it.downloads,
        sourceUrl: watchUrl,
      },
    };
  }
  failures.push(...(it?.failures || ["InnerTube: failed"]));

  // 2. Invidious instances (parallel race)
  const inv = await firstOk(
    INVIDIOUS_INSTANCES.map((inst) =>
      invidiousYouTube(videoId, inst).catch(() => null),
    ),
  );
  if (inv) {
    return {
      status: true,
      result: {
        title: inv.meta?.title || "YouTube Video",
        author: inv.meta?.author || "",
        thumbnail: inv.meta?.thumbnail || fallbackThumb,
        downloads: inv.downloads,
        sourceUrl: watchUrl,
      },
    };
  }
  failures.push("Invidious: all instances failed");

  // 3. Piped instances (parallel race)
  const piped = await firstOk(
    PIPED_INSTANCES.map((inst) =>
      pipedYouTube(videoId, inst).catch(() => null),
    ),
  );
  if (piped) {
    return {
      status: true,
      result: {
        title: piped.meta?.title || "YouTube Video",
        author: piped.meta?.author || "",
        thumbnail: piped.meta?.thumbnail || fallbackThumb,
        downloads: piped.downloads,
        sourceUrl: watchUrl,
      },
    };
  }
  failures.push("Piped: all instances failed");

  // 4. Cobalt public instance as last resort
  const [mp4, mp3] = await Promise.all([
    cobaltYouTube(watchUrl, "auto"),
    cobaltYouTube(watchUrl, "audio"),
  ]);
  if (mp4 || mp3) {
    const downloads = [];
    if (mp4) downloads.push({ type: "MP4", url: mp4 });
    if (mp3) downloads.push({ type: "MP3", url: mp3 });
    let title = "YouTube Video";
    try {
      const oe = await scraperFetch({
        url: `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`,
      });
      if (oe?.title) title = oe.title;
      if (oe?.thumbnail_url) fallbackThumb = oe.thumbnail_url;
    } catch (_) {}
    return {
      status: true,
      result: {
        title,
        thumbnail: fallbackThumb,
        downloads,
        sourceUrl: watchUrl,
      },
    };
  }

  return {
    status: false,
    message: youTubeErrorMessage(failures),
    ytError: true,
    ytDebug: failures,
  };
}

// Turn InnerTube playability failures into a NewPipe-style user message
function youTubeErrorMessage(failures) {
  const text = (failures || []).join(" | ");
  if (/LOGIN_REQUIRED/i.test(text)) {
    return "YouTube requires sign-in to confirm you're not a bot. Try switching network (Wi-Fi/mobile data) or VPN, then retry.";
  }
  if (/AGE_CHECK|age/i.test(text)) {
    return "This video is age-restricted and requires a YouTube sign-in.";
  }
  if (/VIDEO_UNAVAILABLE|Private video|unavailable/i.test(text)) {
    return "This video is unavailable or private.";
  }
  if (/UNPLAYABLE|not playable/i.test(text)) {
    return "This video can't be played.";
  }
  if (/Copyright|copyright/i.test(text)) {
    return "This video is blocked due to copyright restrictions.";
  }
  if (/members|join this channel/i.test(text)) {
    return "This video is for channel members only.";
  }
  const ytReason = (failures || [])
    .map((f) => f.split("—").pop()?.trim())
    .find((r) => r && r.length > 3 && !/network error|no streams/i.test(r));
  return ytReason
    ? `YouTube error: ${ytReason}`
    : "YouTube resolution failed on all methods. Try again later or use a VPN.";
}

export async function scrapeYouTube(...args) {
  const ytUrl = args[0];
  const vidMatchEarly = String(ytUrl || "").match(
    /(?:v=|youtu\.be\/|shorts\/|live\/|embed\/)([A-Za-z0-9_-]{11})/,
  );
  const isPlaylist =
    typeof ytUrl === "string" &&
    ytUrl.includes("list=") &&
    (!vidMatchEarly || ytUrl.includes("/playlist"));
  const core = await loadCoreScrapers();
  let res = null;
  try {
    res = await core.scrapeYouTube(...args);
  } catch (_) {}
  if (res && res.status) return res;
  // Fallback via cobalt for single videos only
  const vidMatch = String(ytUrl || "").match(
    /(?:v=|youtu\.be\/|shorts\/|live\/|embed\/)([A-Za-z0-9_-]{11})/,
  );
  if (!vidMatch || isPlaylist) {
    return res && res.requireSource
      ? res
      : { status: false, message: "YouTube resolution failed" };
  }
  const videoUrl = `https://www.youtube.com/watch?v=${vidMatch[1]}`;

  // 1. InnerTube (NewPipe-style) — direct googlevideo URLs, most reliable
  const itResult = await youtubeInnerTube(vidMatch[1]);
  const itDownloads = itResult?.downloads;
  if (itDownloads?.length) {
    let title = "YouTube Video";
    let thumbnail = `https://i.ytimg.com/vi/${vidMatch[1]}/hqdefault.jpg`;
    try {
      const oe = await scraperFetch({
        url: `https://www.youtube.com/oembed?url=${encodeURIComponent(videoUrl)}&format=json`,
      });
      if (oe?.title) title = oe.title;
      if (oe?.thumbnail_url) thumbnail = oe.thumbnail_url;
    } catch (_) {}
    return {
      status: true,
      result: { title, thumbnail, downloads: itDownloads, sourceUrl: videoUrl },
    };
  }

  // 2. Cobalt public instance fallback
  const [mp4, mp3] = await Promise.all([
    cobaltYouTube(videoUrl, "auto"),
    cobaltYouTube(videoUrl, "audio"),
  ]);
  const ytErrorMsg = youTubeErrorMessage(itResult?.failures);
  if (!mp4 && !mp3) {
    return {
      status: false,
      message: ytErrorMsg,
      ytError: true,
      ytDebug: itResult?.failures || [],
    };
  }
  let title = "YouTube Video";
  let thumbnail = `https://i.ytimg.com/vi/${vidMatch[1]}/hqdefault.jpg`;
  try {
    const oe = await scraperFetch({
      url: `https://www.youtube.com/oembed?url=${encodeURIComponent(videoUrl)}&format=json`,
    });
    if (oe?.title) title = oe.title;
    if (oe?.thumbnail_url) thumbnail = oe.thumbnail_url;
  } catch (_) {}
  const downloads = [];
  if (mp4) downloads.push({ type: "MP4", url: mp4 });
  if (mp3) downloads.push({ type: "MP3", url: mp3 });
  if (!downloads.length) {
    return res && res.requireSource
      ? res
      : { status: false, message: ytErrorMsg, ytError: true };
  }
  return {
    status: true,
    result: { title, thumbnail, downloads, sourceUrl: videoUrl },
  };
}
export function setYouTubeSource(...args) { loadCoreScrapers().then((m) => m.setYouTubeSource(...args)); }

export async function scrapeInstagram(...args) { return (await loadCoreScrapers()).scrapeInstagram(...args); }
export function setInstagramSource(...args) { loadCoreScrapers().then((m) => m.setInstagramSource(...args)); }

export async function scrapeTwitter(...args) { return (await loadCoreScrapers()).scrapeTwitter(...args); }
export function setTwitterSource(...args) { loadCoreScrapers().then((m) => m.setTwitterSource(...args)); }

export async function scrapeSpotify(...args) { return (await loadCoreScrapers()).scrapeSpotify(...args); }
export function setSpotifySource(...args) { loadCoreScrapers().then((m) => m.setSpotifySource(...args)); }

export async function scrapeBilibili(...args) { return (await loadCoreScrapers()).scrapeBilibili(...args); }
export async function scrapePixiv(...args) { return (await loadCoreScrapers()).scrapePixiv(...args); }
export async function scrapeRedNote(...args) { return (await loadCoreScrapers()).scrapeRedNote(...args); }

// Extract the first balanced {...} JSON object after a marker like
// "window._ROUTER_DATA" in a server-rendered page.
function extractJsonAfter(html, marker) {
  const i = String(html || "").indexOf(marker);
  if (i === -1) return null;
  let s = String(html).slice(i + marker.length).trimStart();
  if (s.startsWith("=")) s = s.slice(1).trimStart();
  let depth = 0,
    inStr = false,
    esc = false,
    end = -1;
  for (let j = 0; j < s.length; j++) {
    const c = s[j];
    if (esc) {
      esc = false;
      continue;
    }
    if (c === "\\") {
      esc = true;
      continue;
    }
    if (c === '"') {
      inStr = !inStr;
      continue;
    }
    if (inStr) continue;
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) {
        end = j + 1;
        break;
      }
    }
  }
  if (end === -1) return null;
  try {
    return JSON.parse(s.slice(0, end));
  } catch (_) {
    return null;
  }
}

// Find the aweme detail object inside _ROUTER_DATA / _SSR_DATA payloads.
function findAwemeDetail(obj, seen = new Set()) {
  if (!obj || typeof obj !== "object" || seen.has(obj)) return null;
  seen.add(obj);
  if (obj.videoInfoRes) {
    const vir = obj.videoInfoRes;
    const it = (vir.item_list || [])[0] || vir.aweme_detail || null;
    if (it) return it;
  }
  if (obj.aweme_detail) return obj.aweme_detail;
  if (Array.isArray(obj.item_list) && obj.item_list[0]?.aweme_id) {
    return obj.item_list[0];
  }
  for (const k in obj) {
    const hit = findAwemeDetail(obj[k], seen);
    if (hit) return hit;
  }
  return null;
}

function extractAwemeFromPage(html) {
  for (const marker of [
    "window._ROUTER_DATA",
    "window._SSR_DATA",
    "window._RENDER_DATA",
    "window.__INIT_PROPS__",
  ]) {
    const obj = extractJsonAfter(html, marker);
    const aw = obj && findAwemeDetail(obj);
    if (aw) return aw;
  }
  return null;
}

// Douyin watermark-preserving resolver: tries iesdouyin iteminfo API,
// then the share-page HTML for playwm/play_addr URLs (watermarked variants).
async function douyinWatermarkMedia(rawPageUrl) {
  try {
    let pageUrl = String(rawPageUrl || "");
    const headers = {
      "User-Agent":
        "Mozilla/5.0 (iPhone; CPU iPhone OS 16_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.5 Mobile/15E148 Safari/604.1",
      Referer: "https://www.douyin.com/",
      Accept: "application/json, text/plain, */*",
    }
    const dlHeaders = { Referer: "https://www.douyin.com/" };
    const fix = (u) =>
      String(u || "")
        .replace(/^\/\//, "https://")
        .replace(/\\\//g, "/")
        .replace(/&amp;/g, "&");
    const unesc = (s) =>
      String(s || "")
        .replace(/\\\//g, "/")
        .replace(/\\u002F/gi, "/")
        .replace(/&amp;/g, "&");

    // Resolve short links (v.douyin.com/...) — they carry no aweme id.
    let idMatch = pageUrl.match(/(\d{15,22})/);
    if (!idMatch) {
      try {
        const r = await scraperFetch(
          {
            url: pageUrl,
            headers,
            rawResponse: true,
          },
          "Douyin WM resolve",
        );
        const candidates = [
          r?.url || "",
          typeof r?.data === "string" ? r.data : "",
        ];
        for (const c of candidates) {
          const m = String(c).match(
            /(\d{15,22})|share\/video\/(\d{15,22})|video\/(\d{15,22})/,
          );
          if (m) {
            idMatch = [m[0], m[1] || m[2] || m[3]];
            break;
          }
        }
      } catch (_) {}
    }
    if (!idMatch) return null;
    const id = idMatch[1] || idMatch[0];

    let title = "";
    let cover = "";
    const downloads = [];

    // 1. iesdouyin iteminfo API
    try {
      const res = await scraperFetch(
        {
          url: `https://www.iesdouyin.com/web/api/v2/aweme/iteminfo/?item_ids=${id}`,
          headers,
          rawResponse: true,
        },
        "Douyin WM API",
      );
      const dd =
        typeof res?.data === "string"
          ? JSON.parse(res.data)
          : (res?.data ?? res);
      const aw = dd?.item_list?.[0];
      if (aw) {
        title = aw.desc || "";
        cover = fix(
          aw.video?.cover?.url_list?.[0] ||
            aw.video?.origin_cover?.url_list?.[0] ||
            "",
        );
        const v = aw.video || {};
        // The watermarked (playwm) URL is mandatory — without it this
        // resolver has nothing official to offer.
        const wmUrl = fix(
          (v.playwm?.url_list || [])[0] ||
            fix((v.play_addr?.url_list || [])[0] || ""),
        );
        const cleanUrl = fix((v.download_addr?.url_list || [])[0] || "");
        if (wmUrl) {
          downloads.push({
            type: "MP4 (watermark)",
            url: wmUrl,
            headers: dlHeaders,
          });
        }
        if (cleanUrl && cleanUrl !== wmUrl) {
          downloads.push({
            type: "MP4",
            url: cleanUrl,
            headers: dlHeaders,
          });
        }
      }
    } catch (_) {}

    // 2. Share page fallback — the page only embeds video data once the
    // first hit has set a `ttwid` cookie, so request twice and replay it.
    // Try both iesdouyin.com and m.douyin.com share hosts.
    const shareHosts = [
      "https://www.iesdouyin.com",
      "https://m.douyin.com",
    ];
    for (const host of shareHosts) {
      if (downloads.length) break;
      try {
        const shareUrl = `${host}/share/video/${id}/`;
        let html = "";
        let cookie = "";
        for (let attempt = 0; attempt < 2; attempt++) {
          const page = await scraperFetch(
            {
              url: shareUrl,
              headers: {
                ...headers,
                Accept: "text/html",
                ...(cookie ? { Cookie: cookie } : {}),
              },
              rawResponse: true,
            },
            "Douyin WM page",
          );
          html = typeof page?.data === "string" ? page.data : "";
          if (/videoInfoRes|play_addr|playwm/.test(html)) break;
          const hdrs = page?.headers || {};
          const sc = String(
            hdrs["set-cookie"] ||
              hdrs["Set-Cookie"] ||
              Object.entries(hdrs).find(
                ([k]) => String(k).toLowerCase() === "set-cookie",
              )?.[1] ||
              "",
          );
          const tm = sc.match(/ttwid=([^;\s]+)/);
          if (tm) cookie = `ttwid=${tm[1]}`;
          else break;
        }
        if (html) {
          const aw = extractAwemeFromPage(html);
          if (aw) {
            title = title || aw.desc || "";
            cover =
              cover ||
              fix(aw.video?.cover?.url_list?.[0] || "") ||
              fix(aw.video?.origin_cover?.url_list?.[0] || "");
            const v = aw.video || {};
            // play_addr on the share page IS the playwm (watermarked) URL
            const wmUrl = fix(
              (v.play_addr?.url_list || [])[0] ||
                (v.playwm?.url_list || [])[0] ||
                "",
            );
            const brUrl = fix(
              [...(v.bit_rate || [])]
                .reverse()
                .map((b) => b?.play_addr?.url_list?.[0])
                .find(Boolean) || "",
            );
            let vid = v.play_addr?.uri || "";
            if (!vid) {
              const vm = wmUrl.match(/video_id=([^&]+)/);
              if (vm) vid = vm[1];
            }
            const cleanUrl = vid
              ? `https://aweme.snssdk.com/aweme/v1/play/?video_id=${vid}`
              : "";
            if (wmUrl) {
              downloads.push({
                type: "MP4 (watermark)",
                url: wmUrl,
                headers: dlHeaders,
              });
            }
            if (brUrl && brUrl !== wmUrl) {
              downloads.push({
                type: "MP4 (watermark · HQ)",
                url: brUrl,
                headers: dlHeaders,
              });
            }
            if (cleanUrl && cleanUrl !== wmUrl) {
              downloads.push({
                type: "MP4",
                url: cleanUrl,
                headers: dlHeaders,
              });
            }
          } else {
            const grab = (key) => {
              const re = new RegExp(
                `"${key}"[\\s\\S]{0,600}?"url_list"\\s*:\\s*\\[\\s*"([^"]+)"`,
              );
              const m = html.match(re);
              return m ? unesc(m[1]) : "";
            };
            // Watermark URL is required for this resolver to count as success
            const wmUrl = grab("playwm") || grab("play_addr");
            const cleanUrl = grab("download_addr");
            if (wmUrl) {
              downloads.push({
                type: "MP4 (watermark)",
                url: wmUrl,
                headers: dlHeaders,
              });
            }
            if (cleanUrl && cleanUrl !== wmUrl) {
              downloads.push({
                type: "MP4",
                url: cleanUrl,
                headers: dlHeaders,
              });
            }
          }
          if (!title) {
            title =
              html.match(/<title>([^<]+)<\/title>/)?.[1]?.trim() || "";
          }
        }
      } catch (_) {}
    }

    if (!downloads.length) return null;
    return {
      title: title || "Douyin Video",
      thumbnail:
        cover || `https://www.douyin.com/aweme/v1/play/?video_id=${id}`,
      downloads,
    };
  } catch (_) {
    return null;
  }
}

export { douyinWatermarkMedia };

// Combined Douyin resolver: official watermark version first, then the
// standard scraper's downloads appended (deduped by URL). Used by both
// single and batch modes so every parse offers all available formats.
export async function scrapeDouyinCombined(url) {
  const [wm, def] = await Promise.all([
    douyinWatermarkMedia(url).catch(() => null),
    scrapeDouyin(url, { noWm: true }).catch(() => null),
  ]);

  const wmDownloads = (wm?.downloads || [])
    .filter((d) => /watermark/i.test(d.type || ""))
    .map((d) => ({ ...d, type: "MP4 (WATERMARK)" }));
  const defDownloads = def?.result?.downloads || def?.data?.downloads || [];

  const seen = new Set();
  const downloads = [];
  for (const d of [...wmDownloads, ...defDownloads]) {
    const u = String(d?.url || "");
    if (!u || seen.has(u)) continue;
    seen.add(u);
    downloads.push(d);
  }

  if (!downloads.length) {
    return def || { status: false, message: "Douyin parse failed" };
  }
  const base = def?.result || def?.data || {};
  return {
    status: true,
    result: {
      title: base.title || wm?.title || "Douyin Video",
      author: base.author || "",
      thumbnail: base.thumbnail || wm?.thumbnail || "",
      downloads,
      sourceUrl: url,
    },
  };
}

export async function scrapeDouyin(url, opts = {}) {
  const originalUrl = url;
  let targetUrl = url;

  if (typeof url === "string" && (url.includes("v.douyin.com") || url.includes("/share/slides/"))) {
    try {
      let resolvedUrl = url;
      if (url.includes("v.douyin.com")) {
        const fetchRes = await scraperFetch(
          {
            url,
            method: "GET",
            headers: {
              "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 16_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.5 Mobile/15E148 Safari/604.1",
              Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            },
            rawResponse: true,
          },
          "Douyin Resolver"
        );
        if (fetchRes?.url) resolvedUrl = fetchRes.url;
      }
      const slidesMatch = resolvedUrl.match(new RegExp("share/slides/([0-9]{15,22})", "i"));
      if (slidesMatch?.[1]) {
        targetUrl = "https://www.iesdouyin.com/share/video/" + slidesMatch[1] + "/";
      } else if (resolvedUrl && resolvedUrl !== url) {
        targetUrl = resolvedUrl;
      }
    } catch (e) {
      console.warn("[Mori] Douyin resolver warning:", e);
    }
  }

  const c = await loadCoreScrapers();
  const rest = opts?.args || [];
  let res;
  try {
    res = await c.scrapeDouyin(targetUrl, ...rest);
    if (!res || !res.status) {
      await new Promise((r) => setTimeout(r, 400));
      res = await c.scrapeDouyin(targetUrl, ...rest);
    }
  } catch (err) {
    await new Promise((r) => setTimeout(r, 400));
    res = await c.scrapeDouyin(targetUrl, ...rest);
  }

  // Watermark-preserving fallback when the main scraper fails
  // (skipped entirely when caller asked for the default method only)
  if ((!res || !res.status) && !opts?.noWm) {
    const wm = await douyinWatermarkMedia(targetUrl || originalUrl);
    if (wm) {
      res = {
        status: true,
        result: { ...wm, sourceUrl: originalUrl },
      };
    }
  }

  if (res) {
    if (res.result) res.result.sourceUrl = originalUrl;
    if (res.data) res.data.sourceUrl = originalUrl;
    res.sourceUrl = originalUrl;
  }
  return res;
}

export async function scrapeThreads(...args) { return (await loadCoreScrapers()).scrapeThreads(...args); }
export async function scrapePinterest(...args) { return (await loadCoreScrapers()).scrapePinterest(...args); }
export async function scrapeAppleMusic(...args) { return (await loadCoreScrapers()).scrapeAppleMusic(...args); }
export async function scrapeFacebook(...args) { return (await loadCoreScrapers()).scrapeFacebook(...args); }
export async function scrapeBandcamp(...args) { return (await loadCoreScrapers()).scrapeBandcamp(...args); }
export async function scrapeReddit(...args) { return (await loadCoreScrapers()).scrapeReddit(...args); }
export async function scrapeTeraBox(...args) { return (await loadCoreScrapers()).scrapeTeraBox(...args); }
