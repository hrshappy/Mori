import { translations, t } from "../i18n/index.js";
import {
  showToast,
  Filesystem,
  requestWakeLock,
  releaseWakeLock,
  checkWifiOnlyGuard,
  normalizePathInput,
} from "../utils/index.js";
import { currentLang } from "../modules/core.js";
import {
  resolveExtension,
  sanitizeTitle,
  generateFileName,
  detectPlatformFolder,
  resolveUniqueFileName,
} from "../downloader/filename.js";
import { cleanDownloadUrl, buildDownloadHeaders } from "../downloader/headers.js";
import { needsAsyncResolving, resolveDownloadUrl } from "../downloader/resolver.js";
import { saveToStorage } from "../downloader/storage.js";
import { handlePostDownload } from "../downloader/postProcess.js";
import {
  recordDownloadAttempt,
  findDownloadedDuplicate,
  findDuplicateByFingerprint,
  getStoredFileSize,
  invalidateMediaIndex,
} from "../modules/downloadLog.js";
import { showConfirm } from "../modules/modals.js";
import { downloadBubble } from "./downloadBubble.js";

export function cancelCurrentDownload() {
  window._moriDownloadCancelled = true;
  // Dispatch event so history spinner can be cleared
  window.dispatchEvent(new CustomEvent("mori_download_cancelled"));
}

// Expose globally so cancellation can be called from anywhere
window._moriCancelDownload = cancelCurrentDownload;

// Delete a just-saved file by whatever path/URI form it was recorded in.
async function deleteStoredFile(pathOrUri) {
  const raw = String(pathOrUri || "");
  if (!raw) return false;
  if (window.MoriMainBridge?.deleteFile) {
    try {
      if (window.MoriMainBridge.deleteFile(raw)) return true;
      if (!raw.startsWith("/")) {
        if (
          window.MoriMainBridge.deleteFile(
            "/storage/emulated/0/" + raw.replace(/^\/+/, ""),
          )
        )
          return true;
      }
    } catch (_) {}
  }
  if (Filesystem) {
    let clean = raw
      .replace(/^file:\/\//, "")
      .replace(/^content:\/\/[^/]+\//, "")
      .replace(/^.*\/storage\/emulated\/0\//, "")
      .replace(/^\//, "");
    try {
      clean = decodeURIComponent(clean);
    } catch (_) {}
    for (const d of ["EXTERNAL_STORAGE", "DOCUMENTS", "EXTERNAL"]) {
      try {
        await Filesystem.deleteFile({ path: clean, directory: d });
        return true;
      } catch (_) {}
    }
    try {
      await Filesystem.deleteFile({ path: clean });
      return true;
    } catch (_) {}
  }
  return false;
}

function handleCancelCleanup(btn, originalContent, progressContainer) {
  if (btn) {
    btn.disabled = false;
    btn.innerHTML = originalContent;
  }
  if (progressContainer) progressContainer.classList.add("hidden");
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export async function startNativeDownload(
  url,
  type,
  title,
  btn,
  sourceUrl,
  resetCancelFlag = true,
  meta = {},
) {
  if (!url || typeof url !== "string" || !url.trim()) {
    showToast(
      (translations[currentLang]?.["label-error"] || "Error") +
        ": Invalid download link",
    );
    return { success: false, error: "Invalid download link" };
  }

  if (!(await checkWifiOnlyGuard())) {
    return { success: false, error: "Wifi only guard" };
  }

  if (
    url.startsWith("file://") ||
    url.includes("_capacitor_file_") ||
    url.startsWith("content://")
  ) {
    showToast(t("toast-already-local"));
    recordDownloadAttempt({
      title,
      url,
      type,
      sourceUrl,
      success: true,
      skipped: true,
      skipReason: "local",
    });
    return { success: true, skipped: true };
  }

  if (!Filesystem) {
    try {
      if (!url.startsWith("blob:") && !url.startsWith("data:")) {
        const blobRes = await fetch(url).catch(() => null);
        if (blobRes && blobRes.ok) {
          const blobData = await blobRes.blob();
          const blobUrl = URL.createObjectURL(blobData);
          const ext = resolveExtension(type, url);
          const sanitizedTitle = sanitizeTitle(title, type);
          const fileName = generateFileName(
            sanitizedTitle,
            ext,
            sourceUrl,
            url,
            type,
          );
          const a = document.createElement("a");
          a.href = blobUrl;
          a.download = fileName;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
          return { success: true };
        }
      }
    } catch (_) {}
    try {
      const a = document.createElement("a");
      a.href = url;
      a.download = "";
      a.target = "_blank";
      a.click();
    } catch (_) {
      window.open(url, "_blank");
    }
    return { success: true };
  }

  if (resetCancelFlag) {
    window._moriDownloadCancelled = false;
  }
  // If batch already cancelled, bail immediately
  if (window._moriDownloadCancelled) {
    return { success: false, error: "Cancelled" };
  }

  window._moriActiveDownloadUrl = sourceUrl || url;
  window.dispatchEvent(
    new CustomEvent("mori_download_started", {
      detail: { url: sourceUrl || url },
    }),
  );

  const progressBar = document.getElementById("progressBar");
  const progressContainer = document.getElementById("progressContainer");
  const originalContent = btn ? btn.innerHTML : "";

  if (window.Capacitor?.getPlatform?.() === "android") {
    try {
      const status = await Filesystem.checkPermissions();
      if (status.publicStorage !== "granted") {
        await Filesystem.requestPermissions().catch(() => {});
      }
    } catch (e) {
      console.warn("Permission check failed", e);
    }
  }

  // Show floating progress toast ONLY AFTER validation and permissions pass
  const platformLabel = (() => {
    const src = (sourceUrl || url || "").toLowerCase();
    if (src.includes("tiktok")) return "TikTok";
    if (src.includes("instagram")) return "Instagram";
    if (src.includes("youtube")) return "YouTube";
    if (src.includes("twitter") || /(?:^|[/.])x\.com(?:[/?#:]|$)/i.test(src))
      return "Twitter";
    if (src.includes("facebook")) return "Facebook";
    if (src.includes("pinterest")) return "Pinterest";
    if (src.includes("douyin")) return "Douyin";
    if (src.includes("bilibili") || src.includes("b23.tv")) return "Bilibili";
    if (src.includes("spotify")) return "Spotify";
    if (src.includes("bandcamp")) return "Bandcamp";
    if (src.includes("pixiv") || src.includes("pximg")) return "Pixiv";
    if (src.includes("xiaohongshu") || src.includes("rednote"))
      return "RedNote";
    if (src.includes("threads")) return "Threads";
    if (src.includes("reddit") || src.includes("redd.it")) return "Reddit";
    if (
      src.includes("terabox") ||
      src.includes("1024tera") ||
      src.includes("nephobox") ||
      src.includes("4funbox") ||
      src.includes("mirrobox") ||
      src.includes("momerybox") ||
      src.includes("tibibox")
    )
      return "TeraBox";
    if (src.includes("snapchat")) return "Snapchat";
    return "Media";
  })();

  if (window._moriActiveSimInterval) {
    clearInterval(window._moriActiveSimInterval);
    window._moriActiveSimInterval = null;
  }

  window._moriActiveDownloadsCount =
    (window._moriActiveDownloadsCount || 0) + 1;

  const hideProgress = localStorage.getItem("mori_hide_progress") === "true";
  const isMultiDownload =
    window._moriPlaylistDownloading || window._moriActiveDownloadsCount > 1;

  let effectiveTitle = title || "Mori Media";
  const dlId = `dl_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  let itemCancelled = false;
  let progressListener = null;
  let progressUrl = url;

  downloadBubble.addDownload({
    id: dlId,
    title: effectiveTitle,
    platform: platformLabel,
    type: type,
    onCancel: () => {
      itemCancelled = true;
    },
  });

  let currentProgressVal = 0;
  const updateProgress = (pct, statusText, badgeText = null) => {
    if (hideProgress) return;
    if (typeof pct === "number" && !isNaN(pct)) {
      const maxCap = pct >= 100 ? 100 : 99;
      const targetPct = Math.min(
        maxCap,
        Math.max(currentProgressVal, Math.round(pct)),
      );
      currentProgressVal = targetPct;
    }
    if (progressBar) progressBar.style.width = `${currentProgressVal}%`;
    downloadBubble.updateProgress(
      dlId,
      currentProgressVal,
      statusText,
      badgeText,
    );
    if (btn) {
      const b = btn.querySelector(".dl-badge");
      if (b) {
        if (currentProgressVal >= 100) {
          b.textContent = t("status-saved");
        } else if (badgeText) {
          b.textContent = badgeText;
        } else {
          b.textContent = `${currentProgressVal}%`;
        }
      }
    }
  };

  try {
    if (btn) btn.disabled = true;
    if (progressContainer) progressContainer.classList.remove("hidden");
    updateProgress(0, "Downloading...");

    // Acquire Wake Lock & Start Native Foreground Service
    requestWakeLock();
    if (window.MoriMainBridge?.startDownloadService) {
      try {
        window.MoriMainBridge.startDownloadService(
          `Downloading ${platformLabel} ${type || ""}`,
        );
      } catch (e) {
        console.warn("Foreground service start error", e);
      }
    }

    const initialBadge = btn ? btn.querySelector(".dl-badge") : null;
    if (btn) {
      if (initialBadge) {
        initialBadge.textContent = "...";
      } else {
        btn.innerHTML =
          translations[currentLang]?.["btn-processing"] || "Processing...";
      }
    }
    console.log("Starting download for:", url);

    let downloadStartTime = Date.now();
    let lastBytes = 0;
    let lastTime = downloadStartTime;
    let currentSpeedBps = 0;
    let realProgressReceived = false;

    let lastDataTime = Date.now();

    const onRealProgress = (progress) => {
      if (!progress) return;
      if (progress.url && progress.url !== progressUrl) return;
      const bytes = Number(progress.bytes ?? progress.bytesWritten ?? 0);
      const contentLength = Number(progress.contentLength ?? 0);

      if (bytes > 0 || contentLength > 0) {
        realProgressReceived = true;
      }

      const now = Date.now();
      const timeDiff = (now - lastTime) / 1000;
      if (timeDiff >= 0.25) {
        if (bytes > lastBytes) {
          currentSpeedBps = (bytes - lastBytes) / timeDiff;
          lastBytes = bytes;
          lastDataTime = now;
        }
        lastTime = now;
      }

      const elapsedSec = (now - downloadStartTime) / 1000 || 0.001;
      const speed = currentSpeedBps > 0 ? currentSpeedBps : bytes / elapsedSec;

      let pct = 0;
      let statusText = "Downloading...";
      let badgeText = null;

      if (contentLength > 0) {
        pct = Math.min(99, Math.floor((bytes / contentLength) * 100));
        statusText = `${formatBytes(bytes)} / ${formatBytes(contentLength)} (${formatBytes(speed)}/s)`;
        badgeText = `${pct}%`;
      } else if (bytes > 0) {
        // Unknown total length (e.g. chunked streams)
        // Scaled progression that doesn't freeze prematurely at 95%
        const mb = bytes / (1024 * 1024);
        pct = Math.min(94, Math.round(15 + 79 * (mb / (mb + 80))));
        statusText = `${formatBytes(bytes)} (${formatBytes(speed)}/s)`;
        badgeText = formatBytes(bytes);
      }

      if (bytes > 0 && now - lastDataTime > 12000) {
        statusText = `${formatBytes(bytes)} (Stalled...)`;
      }

      updateProgress(pct, statusText, badgeText);
    };

    // Listen for real progress if Filesystem exists
    if (Filesystem?.addListener) {
      try {
        progressListener = await Filesystem.addListener(
          "progress",
          onRealProgress,
        );
      } catch (e) {
        console.warn("Could not attach Filesystem progress listener:", e);
      }
    }

    const ext = resolveExtension(type, url);
    const cleanTypeLabel = (type || "")
      .replace(/\s*\[(MP3|MP4|JPG|PNG|WEBP)\]/gi, "")
      .trim();
    const isTrackType = /^\d+\.\s+/.test(cleanTypeLabel);
    if (isTrackType) {
      effectiveTitle =
        cleanTypeLabel.replace(/^\d+\.\s+/, "").trim() || cleanTypeLabel;
    }

    const sanitizedTitle = sanitizeTitle(title, type);
    let fileName = generateFileName(
      sanitizedTitle,
      ext,
      sourceUrl,
      url,
      type,
    );

    const isAudio = /mp3|audio|128k|48k|m4a|wav|flac/i.test(type);
    const rawVideoFolder = (localStorage.getItem("mori_download_path") || "").trim();
    const rawMusicFolder = (localStorage.getItem("mori_music_path") || "").trim();

    const isAndroid = window.Capacitor?.getPlatform?.() === "android";
    const hasAllFiles = isAndroid && window.MoriMainBridge?.hasAllFilesPermission
      ? window.MoriMainBridge.hasAllFilesPermission()
      : true;

    const defaultVideoFolder = "Download/Mori";
    const defaultMusicFolder = isAndroid ? "Download/Mori/Music" : "Music/Mori";

    let targetFolder = isAudio
      ? (rawMusicFolder || defaultMusicFolder)
      : (rawVideoFolder || defaultVideoFolder);

    if (targetFolder === "Mori") {
      targetFolder = defaultVideoFolder;
    } else if (targetFolder === "Mori/Music") {
      targetFolder = defaultMusicFolder;
    }

    targetFolder =
      normalizePathInput(targetFolder) ||
      (isAudio ? defaultMusicFolder : defaultVideoFolder);

    // Android Scoped Storage fallback:
    // If All Files Access is not granted, automatically save into Download/Mori default
    if (isAndroid && !hasAllFiles) {
      if (!targetFolder.toLowerCase().startsWith("download")) {
        targetFolder = isAudio ? "Download/Mori/Music" : "Download/Mori";
      }
    }

    let fullPath = targetFolder;

    // Auto-Categorize Subfolder per Platform
    if (localStorage.getItem("mori_auto_folder") !== "false") {
      const platformFolder = detectPlatformFolder(sourceUrl, url);
      fullPath = `${fullPath}/${platformFolder}`;
    }

    const directoriesToTry = ["EXTERNAL_STORAGE", "DOCUMENTS", "EXTERNAL"];

    if (Filesystem) {
      // Content-level duplicate check: same source media already saved
      const isBatchDl = !!window._moriBatchDownloading;
      if (!window._moriPlaylistDownloading) {
        const dup = await findDownloadedDuplicate(
          sourceUrl || url,
          type,
          title,
          url,
        );
        if (dup && isBatchDl) {
          // Batch mode: skip silently — no dialog blocking the queue
          recordDownloadAttempt({
            title: effectiveTitle || title,
            url,
            fileUrl: url,
            type,
            sourceUrl,
            success: true,
            skipped: true,
            skipReason: "duplicate",
            path: dup.path || "",
          });
          return {
            success: true,
            skipped: true,
            duplicate: true,
            path: dup.path,
          };
        }
        if (dup) {
          const skipIt = await new Promise((resolve) => {
            const done = (v) => {
              const co = document.getElementById("confirmOverlay");
              if (co) co._onDismissOutside = null;
              resolve(v);
            };
            const co = document.getElementById("confirmOverlay");
            if (co) co._onDismissOutside = () => done(false);
            showConfirm(
              t("dl-already-downloaded") || "Already Downloaded",
              t("dl-dup-msg", { name: dup.name }) ||
                `"${dup.name}" was already downloaded. Skip?`,
              () => done(true),
              () => done(false),
            );
            const okB = document.getElementById("okConfirmBtn");
            const cB = document.getElementById("cancelConfirmBtn");
            if (okB) okB.textContent = t("dl-skip") || "SKIP";
            if (cB) cB.textContent = t("dl-download-again") || "DOWNLOAD AGAIN";
          });
          if (skipIt) {
            recordDownloadAttempt({
              title: effectiveTitle || title,
              url,
              fileUrl: url,
              type,
              sourceUrl,
              success: true,
              skipped: true,
              skipReason: "duplicate",
              path: dup.path || "",
            });
            return { success: true, skipped: true, duplicate: true, path: dup.path };
          }
        }
      }
      for (const dir of directoriesToTry) {
        await Filesystem.mkdir({
          path: fullPath,
          directory: dir,
          recursive: true,
        }).catch((e) => {
          console.warn(`Mkdir on ${dir} failed or exists:`, e);
        });
      }

      const onConflict =
        window._moriPlaylistDownloading || window._moriBatchDownloading
          ? null
          : (dupName) =>
            new Promise((resolve) => {
              const done = (v) => {
                const co = document.getElementById("confirmOverlay");
                if (co) co._onDismissOutside = null;
                resolve(v);
              };
              const co = document.getElementById("confirmOverlay");
              if (co) co._onDismissOutside = () => done("rename");
              showConfirm(
                t("dl-duplicate-title") || "File Exists",
                t("dl-duplicate-msg", { name: dupName }) ||
                  `"${dupName}" already exists.`,
                () => done("skip"),
                () => done("rename"),
              );
              const okB = document.getElementById("okConfirmBtn");
              const cB = document.getElementById("cancelConfirmBtn");
              if (okB)
                okB.textContent = t("dl-skip") || "SKIP";
              if (cB)
                cB.textContent = t("dl-download-anyway") || "DOWNLOAD ANYWAY";
            });
      const uniqueRes = await resolveUniqueFileName(
        fullPath,
        fileName,
        ext,
        directoriesToTry,
        Filesystem,
        btn,
        onConflict,
      );
      if (uniqueRes.skipped) {
        recordDownloadAttempt({
          title: effectiveTitle || title,
          url,
          fileUrl: url,
          type,
          sourceUrl,
          success: true,
          skipped: true,
          skipReason: "exists",
          path: uniqueRes.path || "",
        });
        return {
          success: true,
          skipped: true,
          path: uniqueRes.path,
        };
      }
      fileName = uniqueRes.fileName;
    }

    const checkCancelled = () =>
      Boolean(window._moriDownloadCancelled || itemCancelled);

    if (checkCancelled()) {
      downloadBubble.cancelDownload(dlId);
      handleCancelCleanup(btn, originalContent, progressContainer);
      return { success: false, error: "Cancelled" };
    }

    let actualDownloadUrl = url;
    if (needsAsyncResolving(url)) {
      const resolveRes = await resolveDownloadUrl({
        url,
        btn,
        updateProgress,
        checkCancelled,
      });
      if (resolveRes.cancelled || checkCancelled()) {
        downloadBubble.cancelDownload(dlId);
        handleCancelCleanup(btn, originalContent, progressContainer);
        return { success: false, error: "Cancelled" };
      }
      actualDownloadUrl = resolveRes.url;
    }

    actualDownloadUrl = cleanDownloadUrl(actualDownloadUrl);
    progressUrl = actualDownloadUrl;
    let downloadHeaders = buildDownloadHeaders(
      actualDownloadUrl,
      sourceUrl,
      url,
      meta?.headers,
    );

    // Stall watchdog: if no bytes arrive for STALL_LIMIT_MS, refresh the
    // resolved URL (fresh signed link) and retry the storage save once.
    const STALL_LIMIT_MS = 25000;
    let savedFile = null;
    let successfulDir = null;
    let cancelled = false;
    let stallRetried = false;
    for (;;) {
      let stallTimer = null;
      const stallPromise = new Promise((_, reject) => {
        const tick = () => {
          const idleMs = Date.now() - lastDataTime;
          const neverStarted =
            !realProgressReceived &&
            Date.now() - downloadStartTime > STALL_LIMIT_MS;
          if ((realProgressReceived && idleMs > STALL_LIMIT_MS) || neverStarted) {
            reject(new Error("Download stalled"));
            return;
          }
          stallTimer = setTimeout(tick, 2000);
        };
        stallTimer = setTimeout(tick, 2000);
      });
      try {
        const res = await Promise.race([
          saveToStorage({
            actualDownloadUrl,
            fileName,
            fullPath,
            targetFolder,
            downloadHeaders,
            directoriesToTry,
            checkCancelled,
            onSaving: () => {
              const savingText =
                translations[currentLang]?.["label-saving"] || "SAVING...";
              updateProgress(99, savingText, savingText);
            },
          }),
          stallPromise,
        ]);
        savedFile = res.savedFile;
        successfulDir = res.successfulDir;
        cancelled = res.cancelled;
        break;
      } catch (e) {
        if (
          e?.message === "Download stalled" &&
          !stallRetried &&
          !checkCancelled()
        ) {
          stallRetried = true;
          updateProgress(5, "Connection stalled, refreshing...");
          await new Promise((r) => setTimeout(r, 1500));
          if (needsAsyncResolving(url)) {
            try {
              const rr = await resolveDownloadUrl({
                url,
                btn,
                updateProgress,
                checkCancelled,
              });
              if (rr?.url) actualDownloadUrl = rr.url;
            } catch (_) {}
          }
          actualDownloadUrl = cleanDownloadUrl(actualDownloadUrl);
          progressUrl = actualDownloadUrl;
          downloadHeaders = buildDownloadHeaders(
            actualDownloadUrl,
            sourceUrl,
            url,
            meta?.headers,
          );
          lastDataTime = Date.now();
          lastBytes = 0;
          realProgressReceived = false;
          currentSpeedBps = 0;
          downloadStartTime = Date.now();
          continue;
        }
        throw e;
      } finally {
        if (stallTimer) clearTimeout(stallTimer);
      }
    }

    if (cancelled || checkCancelled()) {
      downloadBubble.cancelDownload(dlId);
      handleCancelCleanup(btn, originalContent, progressContainer);
      return { success: false, error: "Cancelled" };
    }

    if (window._moriActiveSimInterval) {
      clearInterval(window._moriActiveSimInterval);
      window._moriActiveSimInterval = null;
    }

    // Post-download fingerprint check: if an identical file (same byte
    // size, matching title/category) already exists on device, this copy
    // is a duplicate — delete it and record a skip instead of success.
    try {
      const fpPath = savedFile?.path || savedFile?.uri || "";
      const fpSize = fpPath ? await getStoredFileSize(fpPath) : 0;
      if (fpSize > 0) {
        const fpDup = await findDuplicateByFingerprint(
          fpSize,
          type,
          effectiveTitle || title,
          fpPath,
        );
        if (fpDup) {
          await deleteStoredFile(fpPath);
          invalidateMediaIndex();
          recordDownloadAttempt({
            title: effectiveTitle || title,
            url,
            fileUrl: actualDownloadUrl,
            type,
            sourceUrl,
            success: true,
            skipped: true,
            skipReason: "duplicate",
            path: fpDup.path || "",
            size: fpSize,
          });
          downloadBubble.cancelDownload(dlId);
          handleCancelCleanup(btn, originalContent, progressContainer);
          showToast(
            t("dl-dup-removed") ||
              "Duplicate file removed — already downloaded",
          );
          return {
            success: true,
            skipped: true,
            duplicate: true,
            path: fpDup.path || "",
          };
        }
      }
    } catch (_) {}

    updateProgress(100, t("status-saved"));
    downloadBubble.completeDownload(dlId, t("status-saved"));

    if (btn) {
      const b = btn.querySelector(".dl-badge");
      if (b) {
        b.textContent = t("status-saved");
        b.style.backgroundColor = "";
        b.style.color = "";
      } else {
        btn.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" style="margin-right:8px"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg> ${t("status-saved")}`;
      }
    }

    const postRes = await handlePostDownload({
      savedFile,
      successfulDir,
      sourceUrl,
      url,
      effectiveTitle,
      fileName,
      targetFolder,
      btn,
      originalContent,
      progressContainer,
      meta,
    });
    recordDownloadAttempt({
      title: effectiveTitle,
      url,
      fileUrl: actualDownloadUrl,
      type,
      sourceUrl,
      success: postRes?.success !== false,
      error: postRes?.success === false ? postRes?.error || "" : "",
      path: postRes?.path || savedFile?.uri || "",
      size: await getStoredFileSize(postRes?.path || savedFile?.uri || ""),
    });
    invalidateMediaIndex();
    return postRes;
  } catch (err) {
    console.error("Download failed", err);
    if (window._moriActiveSimInterval) {
      clearInterval(window._moriActiveSimInterval);
      window._moriActiveSimInterval = null;
    }

    let errorMsg = err?.message || "Download failed";
    if (
      errorMsg.includes("Network") ||
      errorMsg.includes("timeout") ||
      errorMsg.includes("connection")
    ) {
      errorMsg =
        translations[currentLang]?.["toast-connection-lost"] ||
        "Network connection error";
    }

    downloadBubble.failDownload(dlId, errorMsg);

    // Trigger System Tray Notification when download fails
    if (
      !window._moriPlaylistDownloading &&
      window.MoriMainBridge?.showFailedNotification
    ) {
      try {
        window.MoriMainBridge.showFailedNotification(
          effectiveTitle || "Media",
          errorMsg,
        );
      } catch (_) {}
    }

    if (btn) {
      btn.disabled = false;
      const b = btn.querySelector(".dl-badge");
      if (b) {
        if (window._moriPlaylistDownloading) {
          b.textContent = t("status-failed");
          b.style.backgroundColor = "var(--color-danger, #ef4444)";
          b.style.color = "#ffffff";
        } else {
          b.textContent =
            translations[currentLang]?.["label-download"] || "DOWNLOAD";
        }
      } else {
        btn.innerHTML = originalContent;
      }
    }
    if (!window._moriPlaylistDownloading && progressContainer) {
      progressContainer.classList.add("hidden");
    }

    recordDownloadAttempt({
      title: effectiveTitle,
      url,
      fileUrl: progressUrl || url,
      type,
      sourceUrl,
      success: false,
      error: errorMsg,
    });

    return {
      success: false,
      error: errorMsg,
    };
  } finally {
    window._moriActiveDownloadsCount = Math.max(
      0,
      (window._moriActiveDownloadsCount || 1) - 1,
    );
    window._moriActiveDownloadUrl = null;
    window.dispatchEvent(new CustomEvent("mori_download_ended"));
    if (!window._moriPlaylistDownloading && window._moriActiveDownloadsCount === 0) {
      releaseWakeLock();
      if (window.MoriMainBridge?.stopDownloadService) {
        try {
          window.MoriMainBridge.stopDownloadService();
        } catch (_) {}
      }
    }
    if (window._moriActiveSimInterval) {
      clearInterval(window._moriActiveSimInterval);
      window._moriActiveSimInterval = null;
    }
    if (progressListener) {
      try {
        await progressListener.remove?.();
      } catch (_) {}
    }
  }
}
