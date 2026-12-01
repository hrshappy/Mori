// download.js — main download flow (analyze + batch download)
import { translations, t } from "../i18n/index.js";
import { convertImagesToPdf } from "../utils/pdfHelper.js";
import {
  Filesystem,
  showToast,
  cleanUrl,
  parseShareText,
  normalizeLooseUrl,
  handleScrapeError,
  checkWifiOnlyGuard,
  getNetworkStatus,
  autoClearInputBox,
  stopAllMedia,
} from "../utils/index.js";
import { startNativeDownload, renderResult, escapeHtml } from "../ui.js";
import { cancelCurrentDownload } from "../ui/nativeDownload.js";
import { showConfirm, hideConfirm, showInfoModal } from "./modals.js";
import { saveToHistory, safeSetHistory } from "./history.js";
import { extractBatchUrls, analyzeUrlSilent } from "./batchManager.js";
import {
  getParseMode,
  modeToPreferServer,
  refreshParseModeSelect,
} from "./parseMode.js";
import { findDownloadedDuplicate } from "./downloadLog.js";
import {
  setTikTokSource,
  scrapeTikTok,
  setInstagramSource,
  scrapeInstagram,
  setYouTubeSource,
  scrapeYouTube,
  scrapeYouTubeNewPipe,
  setTwitterSource,
  scrapeTwitter,
  setSpotifySource,
  scrapeSpotify,
  scrapePinterest,
  scrapeAppleMusic,
  scrapeFacebook,
  scrapeRedNote,
  scrapeDouyinCombined,
  scrapeBilibili,
  scrapeThreads,
  scrapeBandcamp,
  scrapePixiv,
  scrapeReddit,
  scrapeTeraBox,
} from "../scrapers/index.js";
import {
  decodeHtmlEntities,
  isBatchMode,
  batchUrlInput,
  batchModalOverlay,
  batchProgressList,
  batchModalCounter,
  batchDownloadAllBtn,
  resultSection,
  loader,
  downloadBtn,
  urlInput,
  currentLang,
  currentSlideIndex,
  slideData,
  setCurrentSlideIndex,
  setSlideData,
  confirmTitle,
  confirmMessage,
  confirmOverlay,
  okConfirmBtn,
  cancelConfirmBtn,
  updateGreeting,
} from "./core.js";

let loaderTimeout = null;

function clearLoaderTimeout() {
  if (loaderTimeout) {
    clearTimeout(loaderTimeout);
    loaderTimeout = null;
  }
}

function showLoader() {
  clearLoaderTimeout();
  if (loader) loader.classList.remove("hidden");
}

function hideLoader(delay = 0) {
  clearLoaderTimeout();
  if (delay > 0) {
    loaderTimeout = setTimeout(() => {
      if (loader) loader.classList.add("hidden");
      loaderTimeout = null;
    }, delay);
  } else {
    if (loader) loader.classList.add("hidden");
  }
}

async function enforceNetworkGuards() {
  if (!(await checkWifiOnlyGuard())) return false;

  const isCellularWarning =
    localStorage.getItem("mori_cellular_warning") === "true";
  if (isCellularWarning) {
    const netStatus = await getNetworkStatus();
    if (netStatus.connectionType === "cellular") {
      const confirmed = await new Promise((resolve) => {
        showConfirm(
          t("title-cellular-warning"),
          translations[currentLang]["msg-cellular-warning"] ||
            "You are connected to Cellular Data. Proceed with media download?",
          () => resolve(true),
          () => resolve(false),
        );
      });
      if (!confirmed) return false;
    }
  }
  return true;
}

downloadBtn.addEventListener("click", async () => {
  if (downloadBtn.classList.contains("is-cancelling")) return;

  if (isBatchMode) {
    const rawBatchText = batchUrlInput ? batchUrlInput.value : "";
    const batchUrls = extractBatchUrls(rawBatchText);

    if (batchUrls.length === 0) {
      showToast(
        translations[currentLang]["toast-no-batch-urls"] ||
          "No valid URLs found in text",
      );
      return;
    }

    if (!(await enforceNetworkGuards())) return;

    const batchParseMode = getParseMode();
    const preferServer = modeToPreferServer(batchParseMode);
    // Hide the parse-method selector while analysis runs — it reappears
    // with platform-specific options once parsing finishes.
    document.getElementById("parseModeSelect")?.classList.add("hidden");
    window._moriBatchAnalyzing = true;
    window._moriBatchParsed = false;
    window._moriBatchFormatItems = [];
    // Persist the queue so a crash/restart can restore it
    try {
      localStorage.setItem(
        "mori_batch_queue",
        JSON.stringify({ ts: Date.now(), urls: batchUrls }),
      );
    } catch (_) {}

    if (batchModalOverlay && batchProgressList) {
      batchProgressList.innerHTML = "";
      if (batchModalCounter) {
        batchModalCounter.textContent = `0 / ${batchUrls.length}`;
      }
      if (batchDownloadAllBtn) batchDownloadAllBtn.classList.add("hidden");
      batchModalOverlay.classList.remove("hidden");
      window._moriBatchMinimized = false;

      // ── Minimize / restore floating queue bar ──────────────
      const minBtn = document.getElementById("batchMinimizeBtn");
      let minBar = document.getElementById("batchMinBar");
      const ensureMinBar = () => {
        if (minBar) return minBar;
        minBar = document.createElement("button");
        minBar.id = "batchMinBar";
        minBar.type = "button";
        minBar.className = "batch-min-bar hidden";
        document.body.appendChild(minBar);
        minBar.addEventListener("click", () => {
          window._moriBatchMinimized = false;
          batchModalOverlay.classList.remove("hidden");
          minBar.classList.add("hidden");
        });
        return minBar;
      };
      const syncMinBar = () => {
        if (!minBar || minBar.classList.contains("hidden")) return;
        // Show just the queue position as a badge on the small button
        const counter = batchModalCounter?.textContent || "";
        const m = counter.match(/(\d+)\s*\/\s*(\d+)/);
        minBar.dataset.count = m ? `${m[1]}/${m[2]}` : "";
        minBar.textContent = "≡";
      };
      const setMinimized = (on) => {
        window._moriBatchMinimized = !!on;
        if (on) {
          batchModalOverlay.classList.add("hidden");
          ensureMinBar().classList.remove("hidden");
          syncMinBar();
        } else {
          batchModalOverlay.classList.remove("hidden");
          minBar?.classList.add("hidden");
        }
      };
      if (minBtn) {
        minBtn.onclick = () => setMinimized(true);
      }

      const batchResults = [];
      let completedCount = 0;

      // Render initial pending queue list
      batchUrls.forEach((bUrl, idx) => {
        const itemEl = document.createElement("div");
        itemEl.className = "batch-item";
        itemEl.id = `batchItem_${idx}`;
        itemEl.innerHTML = `
          <div class="batch-item-info">
            <div class="batch-item-title">Link ${idx + 1}</div>
            <div class="batch-item-url">${escapeHtml(bUrl)}</div>
          </div>
          <div class="batch-item-status pending">PENDING</div>
        `;
        batchProgressList.appendChild(itemEl);
      });

      let batchCancelled = false;
      for (let i = 0; i < batchUrls.length; i++) {
        // Hidden = user closed (cancel); minimized keeps the queue running
        if (
          batchModalOverlay.classList.contains("hidden") &&
          !window._moriBatchMinimized
        ) {
          batchCancelled = true;
          break;
        }
        const bUrl = batchUrls[i];
        const statusEl = document.querySelector(
          `#batchItem_${i} .batch-item-status`,
        );
        const titleEl = document.querySelector(
          `#batchItem_${i} .batch-item-title`,
        );

        if (statusEl) {
          statusEl.className = "batch-item-status analyzing";
          statusEl.textContent = t("status-analyzing");
        }

        const data = await analyzeUrlSilent(bUrl, preferServer);
        completedCount++;
        if (batchModalCounter) {
          batchModalCounter.textContent = `${completedCount} / ${batchUrls.length}`;
        }
        syncMinBar();

        if (data && data.status) {
          const decodedTitle = decodeHtmlEntities(
            data.result?.title || "Media File",
          );

          // Pre-download duplicate detection: drop already-saved formats.
          // Per-item title is used when available so multi-item pages
          // (slides, playlists, photo sets) never false-positive.
          // Use the same source identity the downloader will record:
          // batchDl passes item.url (= bUrl) as sourceUrl.
          const dupSrc = bUrl;
          const origDls = data.result?.downloads || [];
          // Count items per media category — ambiguous groups without
          // per-item titles can't be verified accurately, so keep them.
          const catCount = {};
          const catOf = (d) =>
            /mp3|audio|m4a|wav|flac|aac|opus|weba|128k|48k/i.test(
              `${d.type || ""} ${d.url || ""}`,
            )
              ? "audio"
              : /jpe?g|png|webp|gif|bmp|avif|image|photo/i.test(
                    `${d.type || ""} ${d.url || ""}`,
                  )
                ? "image"
                : "video";
          origDls.forEach((d) => {
            const c = catOf(d);
            catCount[c] = (catCount[c] || 0) + 1;
          });
          const keptDls = [];
          let dupSkipped = 0;
          for (const dl of origDls) {
            const isTrack = /^\d+\.\s+/.test(dl.type || "");
            const dlTitle =
              dl.title ||
              dl.name ||
              (isTrack ? String(dl.type).replace(/^\d+\.\s+/, "") : "") ||
              "";
            const ambiguous =
              catCount[catOf(dl)] > 1 && !dlTitle;
            const dup = ambiguous
              ? null
              : await findDownloadedDuplicate(
                  dupSrc,
                  dl.type,
                  dlTitle || undefined,
                  dl.url,
                );
            if (dup) dupSkipped++;
            else keptDls.push(dl);
          }

          if (origDls.length > 0 && keptDls.length === 0) {
            // Everything already downloaded — skip entirely
            if (statusEl) {
              statusEl.className = "batch-item-status skipped";
              statusEl.textContent = t("status-duplicate") || "DUPLICATE";
            }
            continue;
          }
          if (keptDls.length !== origDls.length) {
            data.result.downloads = keptDls;
          }

          const entry = { url: bUrl, data };
          batchResults.push(entry);

          // Douyin items carry merged formats (watermark + standard) —
          // collect them so ONE queue-level picker can be shown later.
          if (
            /douyin\.com|iesdouyin\.com/.test(bUrl) &&
            (data.result?.downloads || []).length > 1
          ) {
            window._moriBatchFormatItems =
              window._moriBatchFormatItems || [];
            window._moriBatchFormatItems.push({
              url: bUrl,
              downloads: data.result.downloads,
            });
          }

          if (titleEl) {
            titleEl.textContent = decodedTitle;
          }
          if (statusEl) {
            statusEl.className = "batch-item-status success";
            statusEl.textContent = t("status-ready");
          }

          if (localStorage.getItem("mori_incognito") !== "true") {
            const history = JSON.parse(
              localStorage.getItem("mori_history") || "[]",
            );
            const newHistoryItem = {
              id: Date.now() + i + Math.floor(Math.random() * 1000),
              url: bUrl,
              sourceUrl: data.result.sourceUrl || bUrl,
              title: decodedTitle,
              author: data.result.author || "Creator",
              thumbnail: (typeof data.result.thumbnail === "string" && data.result.thumbnail.startsWith("data:") && data.result.thumbnail.length > 25000) ? "" : (data.result.thumbnail || ""),
              downloads: data.result.downloads || [],
              date: new Date().toLocaleDateString("en-US", {
                month: "short",
                day: "numeric",
                year: "numeric",
              }),
              timestamp: Date.now() + i,
            };

            history.unshift(newHistoryItem);
            safeSetHistory(history);
            if (typeof updateGreeting === "function") updateGreeting();
          }
        } else {
          if (statusEl) {
            if (data && data.isPlaylist) {
              statusEl.className = "batch-item-status skipped";
              statusEl.textContent = t("status-skipped-playlist");
            } else {
              statusEl.className = "batch-item-status error";
              statusEl.textContent = t("status-failed");
            }
          }
        }
      }

      window._moriBatchAnalyzing = false;
      window._moriBatchParsed = true;
      // Parse finished — reveal the platform-specific method selector
      refreshParseModeSelect(true);
      if (batchCancelled) {
        // User closed the modal — clear queue snapshot + minimized state
        try {
          localStorage.removeItem("mori_batch_queue");
        } catch (_) {}
        window._moriBatchMinimized = false;
        document.getElementById("batchMinBar")?.classList.add("hidden");
      }

      if (!batchCancelled && batchResults.length > 0 && batchDownloadAllBtn) {
        // One queue-level format picker for merged-format platforms
        // (Douyin): options come from the first item's download list.
        const fmtSel = document.getElementById("batchQueueFormatSelect");
        const fmtItems = window._moriBatchFormatItems || [];
        if (fmtSel && fmtItems.length) {
          const dls = fmtItems[0].downloads || [];
          if (dls.length > 1) {
            fmtSel.innerHTML = "";
            dls.forEach((d, di) => {
              const opt = document.createElement("option");
              opt.value = d.type || `Download ${di + 1}`;
              opt.textContent = `Download ${di + 1} · ${
                d.type || "MP4"
              }`;
              fmtSel.appendChild(opt);
            });
            const remembered =
              localStorage.getItem("mori_batch_dy_format") || "";
            const hasRemembered = dls.some((d) => d.type === remembered);
            fmtSel.value = hasRemembered
              ? remembered
              : dls[0].type || "";
            window._moriBatchDlType = fmtSel.value;
            fmtSel.onchange = () => {
              window._moriBatchDlType = fmtSel.value;
              if (fmtSel.value) {
                localStorage.setItem(
                  "mori_batch_dy_format",
                  fmtSel.value,
                );
              }
            };
            fmtSel.classList.remove("hidden");
          } else {
            fmtSel.classList.add("hidden");
            window._moriBatchDlType = "";
          }
        } else if (fmtSel) {
          fmtSel.classList.add("hidden");
          window._moriBatchDlType = "";
        }

        const dlAllText =
          translations[currentLang]["batch-download-all"] || "DOWNLOAD ALL";
        batchDownloadAllBtn.textContent = `${dlAllText} (${batchResults.length})`;
        batchDownloadAllBtn.classList.remove("hidden");

        batchDownloadAllBtn.onclick = async () => {
          if (
            batchModalOverlay.classList.contains("hidden") &&
            !window._moriBatchMinimized
          )
            return;
          batchDownloadAllBtn.disabled = true;
          let batchDownloadCancelled = false;
          const batchCloseBtn = document.getElementById("batchCloseBtn");
          let cancelDlBtn = document.getElementById("batchCancelDownloadBtn");
          try {
          const batchPhotoMode =
            localStorage.getItem("mori_batch_photo_mode") || "all";
          const concurrentLimit = parseInt(
            localStorage.getItem("mori_concurrent") || "1",
            10,
          );

          // ── Setup batch cancel ──────────────────────────────────
          // Swap Close → Cancel Download button
          if (!cancelDlBtn) {
            cancelDlBtn = document.createElement("button");
            cancelDlBtn.id = "batchCancelDownloadBtn";
            cancelDlBtn.textContent =
              translations[currentLang]["btn-cancel-download"] ||
              "CANCEL DOWNLOAD";
          }
          if (batchCloseBtn) {
            batchCloseBtn.style.display = "none";
            batchCloseBtn.parentNode.insertBefore(cancelDlBtn, batchCloseBtn);
          }
          cancelDlBtn.onclick = () => {
            batchDownloadCancelled = true;
            cancelCurrentDownload();
          };

          // Helper to download a single batch item
          async function downloadBatchItem(item, idx) {
            // Skip if cancelled before we start this item
            if (batchDownloadCancelled) {
              const statusEl = document.querySelector(
                `#batchItem_${idx} .batch-item-status`,
              );
              if (statusEl) {
                statusEl.className = "batch-item-status cancelled";
                statusEl.textContent = t("status-cancelled");
              }
              return;
            }

            const statusEl = document.querySelector(
              `#batchItem_${idx} .batch-item-status`,
            );
            if (statusEl) {
              statusEl.className = "batch-item-status downloading";
              statusEl.textContent = t("status-downloading");
            }

            let itemFailed = false;
            const batchDl = async (...args) => {
              const res = await startNativeDownload(...args);
              if (!res?.success) itemFailed = true;
            };

            const downloadsList = item.data.result?.downloads || [];
            const itemTitle = decodeHtmlEntities(
              item.data.result?.title || "Media",
            );

            // Queue-level format choice (e.g. Douyin watermark vs standard)
            const chosenType =
              window._moriBatchDlType &&
              /douyin\.com|iesdouyin\.com/.test(item.url || "")
                ? window._moriBatchDlType
                : "";
            if (chosenType && downloadsList.length > 0) {
              const pick =
                downloadsList.find((d) => d.type === chosenType) ||
                downloadsList[0];
              if (batchDownloadCancelled) {
                if (statusEl) {
                  statusEl.className = "batch-item-status cancelled";
                  statusEl.textContent = t("status-cancelled");
                }
                return;
              }
              if (pick?.url) {
                await batchDl(
                  pick.url,
                  pick.type || "MP4",
                  itemTitle,
                  null,
                  item.url,
                  false,
                );
              }
            } else if (downloadsList.length > 0) {
              const batchFormat =
                localStorage.getItem("mori_batch_format") || "video";

              const photoItems = downloadsList.filter(
                (d) =>
                  /photo|image/i.test(d.type) ||
                  /\.(jpg|jpeg|png|webp)(\?|$)/i.test(d.url),
              );

              const isAudioPost = downloadsList.every(
                (d) =>
                  /audio|mp3|m4a|wav|flac/i.test(d.type) ||
                  /\.(mp3|m4a|wav|flac)(\?|$)/i.test(d.url),
              );

              const videoItems = downloadsList.filter(
                (d) =>
                  (/video/i.test(d.type) ||
                    /\.mp4/i.test(d.url) ||
                    d.type === "MP4" ||
                    /\d+p/i.test(d.type)) &&
                  !photoItems.includes(d),
              );

              const isResolutionTiers =
                photoItems.length === 0 &&
                downloadsList.length > 1 &&
                downloadsList.some(
                  (d) =>
                    /\b\d{3,4}p\b/i.test(d.type) ||
                    d.isMirror ||
                    /^(hd|sd)$/i.test(d.type),
                );

              if (isAudioPost) {
                for (let dIdx = 0; dIdx < downloadsList.length; dIdx++) {
                  if (batchDownloadCancelled) {
                    if (statusEl) {
                      statusEl.className = "batch-item-status cancelled";
                      statusEl.textContent = t("status-cancelled");
                    }
                    return;
                  }
                  const audioItem = downloadsList[dIdx];
                  const audioTitle =
                    downloadsList.length > 1
                      ? `${itemTitle}_${dIdx + 1}`
                      : itemTitle;
                  await batchDl(
                    audioItem.url,
                    audioItem.type,
                    audioTitle,
                    null,
                    item.url,
                    false,
                  );
                }
              } else if (isResolutionTiers) {
                if (batchDownloadCancelled) {
                  if (statusEl) {
                    statusEl.className = "batch-item-status cancelled";
                    statusEl.textContent = t("status-cancelled");
                  }
                  return;
                }

                const targetMedia =
                  batchFormat === "audio"
                    ? (downloadsList.find(
                        (d) =>
                          /audio|mp3/i.test(d.type) ||
                          /\.(mp3|m4a)(\?|$)/i.test(d.url),
                      ) || downloadsList[0])
                    : downloadsList[0];

                await batchDl(
                  targetMedia.url,
                  targetMedia.type,
                  itemTitle,
                  null,
                  item.url,
                  false,
                );
              } else {
                // Carousel / Multi-item post: download video items + photo items
                if (videoItems.length > 0) {
                  for (let vIdx = 0; vIdx < videoItems.length; vIdx++) {
                    if (batchDownloadCancelled) {
                      if (statusEl) {
                        statusEl.className = "batch-item-status cancelled";
                        statusEl.textContent = t("status-cancelled");
                      }
                      return;
                    }
                    const vObj = videoItems[vIdx];
                    const vTitle =
                      videoItems.length > 1 || photoItems.length > 0
                        ? `${itemTitle}_video_${vIdx + 1}`
                        : itemTitle;
                    await batchDl(
                      vObj.url,
                      vObj.type || "MP4",
                      vTitle,
                      null,
                      item.url,
                      false,
                    );
                  }
                }

                if (photoItems.length > 0) {
                  if (batchPhotoMode === "first") {
                    if (batchDownloadCancelled) {
                      if (statusEl) {
                        statusEl.className = "batch-item-status cancelled";
                        statusEl.textContent = t("status-cancelled");
                      }
                      return;
                    }
                    const dlObj = photoItems[0];
                    await batchDl(
                      dlObj.url,
                      dlObj.type || "PHOTO",
                      itemTitle,
                      null,
                      item.url,
                      false,
                    );
                  } else if (batchPhotoMode === "pdf") {
                    if (photoItems.length > 1) {
                      try {
                        const imageUrls = photoItems.map((img) => img.url);
                        const pdfBuffer = await convertImagesToPdf(imageUrls);

                        if (batchDownloadCancelled) {
                          if (statusEl) {
                            statusEl.className = "batch-item-status cancelled";
                            statusEl.textContent = t("status-cancelled");
                          }
                          return;
                        }

                        const sanitizedTitle =
                          itemTitle
                            .replace(/[\\/:*?"<>|#%&{}\[\]@$^+=~`';,]/g, "")
                            .trim()
                            .substring(0, 60) || "Mori_Batch_Album";
                        const pdfFileName = `${sanitizedTitle}.pdf`;
                        let savedPdfPath = `Download/Mori/${pdfFileName}`;
                        let pdfDir = "EXTERNAL_STORAGE";
                        if (
                          window.Capacitor?.isNativePlatform?.() &&
                          Filesystem
                        ) {
                          const base64Pdf = btoa(
                            pdfBuffer.reduce(
                              (acc, byte) => acc + String.fromCharCode(byte),
                              "",
                            ),
                          );
                          try {
                            await Filesystem.writeFile({
                              path: savedPdfPath,
                              directory: "EXTERNAL_STORAGE",
                              data: base64Pdf,
                              recursive: true,
                            });
                            pdfDir = "EXTERNAL_STORAGE";
                          } catch (_) {
                            await Filesystem.writeFile({
                              path: savedPdfPath,
                              directory: "DOCUMENTS",
                              data: base64Pdf,
                              recursive: true,
                            });
                            pdfDir = "DOCUMENTS";
                          }

                          let scanPdfTarget = savedPdfPath;
                          try {
                            const uriObj = await Filesystem.getUri({
                              path: savedPdfPath,
                              directory: pdfDir,
                            });
                            if (uriObj?.uri) scanPdfTarget = uriObj.uri;
                          } catch (_) {}

                          if (window.MoriMainBridge?.scanMediaFile) {
                            try {
                              window.MoriMainBridge.scanMediaFile(scanPdfTarget);
                            } catch (_) {}
                          }
                        } else {
                          const blob = new Blob([pdfBuffer], {
                            type: "application/pdf",
                          });
                          const a = document.createElement("a");
                          a.href = URL.createObjectURL(blob);
                          a.download = pdfFileName;
                          a.click();
                          savedPdfPath = pdfFileName;
                          URL.revokeObjectURL(a.href);
                        }

                        window.dispatchEvent(
                          new CustomEvent("mori_file_saved", {
                            detail: {
                              url: item.url,
                              sourceUrl: item.url,
                              path: savedPdfPath,
                              uri: savedPdfPath,
                              title: `${sanitizedTitle} (PDF)`,
                              thumbnail: item.data?.result?.thumbnail || null,
                              type: "PDF",
                            },
                          }),
                        );
                      } catch (pdfErr) {
                        console.warn("PDF generation failed, fallback:", pdfErr);
                        for (let dIdx = 0; dIdx < photoItems.length; dIdx++) {
                          if (batchDownloadCancelled) {
                            if (statusEl) {
                              statusEl.className = "batch-item-status cancelled";
                              statusEl.textContent = t("status-cancelled");
                            }
                            return;
                          }
                          const dlObj = photoItems[dIdx];
                          const titleWithIdx =
                            photoItems.length > 1
                              ? `${itemTitle}_${dIdx + 1}`
                              : itemTitle;
                          await batchDl(
                            dlObj.url,
                            dlObj.type || "PHOTO",
                            titleWithIdx,
                            null,
                            item.url,
                            false,
                          );
                        }
                      }
                    } else {
                      if (batchDownloadCancelled) {
                        if (statusEl) {
                          statusEl.className = "batch-item-status cancelled";
                          statusEl.textContent = t("status-cancelled");
                        }
                        return;
                      }
                      const dlObj = photoItems[0];
                      await batchDl(
                        dlObj.url,
                        dlObj.type || "PHOTO",
                        itemTitle,
                        null,
                        item.url,
                        false,
                      );
                    }
                  } else {
                    // "all": download all carousel photos
                    for (let dIdx = 0; dIdx < photoItems.length; dIdx++) {
                      if (batchDownloadCancelled) {
                        if (statusEl) {
                          statusEl.className = "batch-item-status cancelled";
                          statusEl.textContent = t("status-cancelled");
                        }
                        return;
                      }
                      const dlObj = photoItems[dIdx];
                      const titleWithIdx =
                        photoItems.length > 1
                          ? `${itemTitle}_${dIdx + 1}`
                          : itemTitle;
                      await batchDl(
                        dlObj.url,
                        dlObj.type || "PHOTO",
                        titleWithIdx,
                        null,
                        item.url,
                        false,
                      );
                    }
                  }
                }
              }
            }

            if (batchDownloadCancelled) {
              if (statusEl) {
                statusEl.className = "batch-item-status cancelled";
                statusEl.textContent = t("status-cancelled");
              }
            } else if (statusEl && itemFailed) {
              statusEl.className = "batch-item-status error";
              statusEl.textContent = t("status-failed");
            } else if (statusEl) {
              statusEl.className = "batch-item-status completed";
              statusEl.textContent = t("status-saved");
            }
          }

          // Concurrent pool — run N downloads at a time
          window._moriBatchDownloading = true;
          try {
          for (let i = 0; i < batchResults.length; i += concurrentLimit) {
            if (batchDownloadCancelled) {
              // Mark all remaining as cancelled
              for (let j = i; j < batchResults.length; j++) {
                const idx = batchUrls.indexOf(batchResults[j].url);
                const statusEl = document.querySelector(
                  `#batchItem_${idx} .batch-item-status`,
                );
                if (statusEl && !statusEl.classList.contains("completed")) {
                  statusEl.className = "batch-item-status cancelled";
                  statusEl.textContent = t("status-cancelled");
                }
              }
              break;
            }
            const chunk = batchResults.slice(i, i + concurrentLimit);
            await Promise.all(
              chunk.map((item) => {
                const idx = batchUrls.indexOf(item.url);
                return downloadBatchItem(item, idx);
              }),
            );
          }
          } finally {
            window._moriBatchDownloading = false;
          }

          if (batchDownloadCancelled) {
            showToast(
              t("toast-download-cancelled"),
            );
          } else {
            showToast(
              t("batch-complete-toast"),
            );
          }
          } catch (err) {
            console.error("[Mori] Batch download failed:", err);
            showToast(
              err?.message ||
                translations[currentLang]?.["batch-complete-toast"] ||
                "Batch download failed",
            );
          } finally {
            if (cancelDlBtn && cancelDlBtn.parentNode) cancelDlBtn.remove();
            if (batchCloseBtn) batchCloseBtn.style.display = "";
            batchDownloadAllBtn.disabled = false;
            window._moriBatchDownloading = false;
            try {
              localStorage.removeItem("mori_batch_queue");
            } catch (_) {}
            // Queue finished — bring the window back if it was minimized
            if (window._moriBatchMinimized) setMinimized(false);
          }
        };
      }
    }
    return;
  }

  // Single mode: make sure the selector reflects this URL's platform
  refreshParseModeSelect(false);

  const rawUrl = urlInput.value.trim();

  if (!rawUrl) return;

  const share = parseShareText(rawUrl);
  const normalized = share?.url || normalizeLooseUrl(rawUrl);
  const url = normalized || rawUrl;
  if (normalized && normalized !== rawUrl) {
    urlInput.value = url;
    urlInput.dispatchEvent(new Event("input"));
  }

  if (share) {
    const code = share.password
      ? t("toast-share-code", { code: share.password })
      : "";
    showToast(
      t("toast-share-kept", {
        platform: t(`share-platform-${share.platform}`),
        code,
      }),
    );
    return;
  }

  if (!(await enforceNetworkGuards())) return;

  const phrases = translations[currentLang]["loader-phrases"];
  const randomPhrase = phrases[Math.floor(Math.random() * phrases.length)];
  const loaderText = loader.querySelector("p");
  if (loaderText) loaderText.textContent = randomPhrase;

  const supportedSection = document.querySelector(".supported-section");
  resultSection.classList.add("hidden");
  // Hide supportedSection when starting a download/preview
  if (supportedSection) supportedSection.classList.add("hidden");

  // Stop any previous media playing in background
  stopAllMedia(document);

  showLoader();
  downloadBtn.disabled = false; // Keep enabled so it acts as Cancel
  downloadBtn.classList.add("is-cancelling");
  downloadBtn.textContent = translations[currentLang]["btn-cancel"] || "CANCEL";

  // Flag to detect if user cancelled analyze
  let analyzeCancelled = false;
  const originalOnClick = downloadBtn._analyzeClickHandler;
  const cancelAnalyzeHandler = () => {
    analyzeCancelled = true;
    cancelCurrentDownload();
    downloadBtn.classList.remove("is-cancelling");
    downloadBtn.disabled = false;
    downloadBtn.textContent =
      translations[currentLang]["btn-analyze"] || "Analyze";
    hideLoader();
    if (supportedSection) supportedSection.classList.remove("hidden");
  };
  downloadBtn.addEventListener("click", cancelAnalyzeHandler, { once: true });

  try {
    let data;
    const pm = getParseMode();
    const preferServer = modeToPreferServer(pm);
    if (analyzeCancelled)
      throw Object.assign(new Error("cancelled"), { _isCancelled: true });
    if (url.includes("tiktok.com") || url.includes("tt.site")) {
      if (preferServer === "server1") setTikTokSource("tiktokio");
      else if (preferServer === "server2") setTikTokSource("tikdownloader");
      else setTikTokSource(null);
      data = await scrapeTikTok(url);
      if (data && data.requireSource) {
        confirmTitle.textContent =
          translations[currentLang]["label-choose-server"] || "Choose Server";
        confirmMessage.textContent = t("server-desc-tiktok");
        if (cancelConfirmBtn) {
          cancelConfirmBtn.textContent = t("btn-server-2");
          cancelConfirmBtn.style.color = "";
        }
        if (okConfirmBtn) {
          okConfirmBtn.textContent = t("btn-server-1");
          okConfirmBtn.style.color = "";
          okConfirmBtn.classList.add("neutral-btn");
        }
        confirmOverlay.classList.remove("hidden");
        confirmOverlay.style.display = "flex";
        const chosen = await new Promise((resolve) => {
          confirmOverlay._onDismissOutside = () => {
            hideConfirm();
            resolve("tiktokio");
          };
          okConfirmBtn.onclick = () => {
            confirmOverlay._onDismissOutside = null;
            hideConfirm();
            resolve("tiktokio");
          };
          cancelConfirmBtn.onclick = () => {
            confirmOverlay._onDismissOutside = null;
            hideConfirm();
            resolve("tikdownloader");
          };
        });
        setTikTokSource(chosen);
        data = await scrapeTikTok(url);
      }
    } else if (url.includes("instagram.com")) {
      if (preferServer === "server1") setInstagramSource("indown");
      else if (preferServer === "server2") setInstagramSource("savevid");
      else setInstagramSource(null);
      data = await scrapeInstagram(url);
      if (data && data.requireSource) {
        confirmTitle.textContent =
          translations[currentLang]["label-choose-server"] || "Choose Server";
        confirmMessage.textContent = t("server-desc-instagram");
        if (cancelConfirmBtn) {
          cancelConfirmBtn.textContent = t("btn-server-2");
          cancelConfirmBtn.style.color = "";
        }
        if (okConfirmBtn) {
          okConfirmBtn.textContent = t("btn-server-1");
          okConfirmBtn.style.color = "";
          okConfirmBtn.classList.add("neutral-btn");
        }
        confirmOverlay.classList.remove("hidden");
        confirmOverlay.style.display = "flex";
        const chosen = await new Promise((resolve) => {
          confirmOverlay._onDismissOutside = () => {
            hideConfirm();
            resolve("indown");
          };
          okConfirmBtn.onclick = () => {
            confirmOverlay._onDismissOutside = null;
            hideConfirm();
            resolve("indown");
          };
          cancelConfirmBtn.onclick = () => {
            confirmOverlay._onDismissOutside = null;
            hideConfirm();
            resolve("savevid");
          };
        });
        setInstagramSource(chosen);
        data = await scrapeInstagram(url);
      }
    } else if (url.includes("youtube.com") || url.includes("youtu.be")) {
      const playlistMatch = url.match(/[?&]list=([^"&?\/\s]+)/i);
      const videoMatch = url.match(
        /(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?|shorts|live)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/i,
      );
      const isPlaylist =
        !!playlistMatch?.[1] && (!videoMatch?.[1] || url.includes("/playlist"));
      const targetYouTubeUrl =
        !isPlaylist && videoMatch?.[1]
          ? `https://www.youtube.com/watch?v=${videoMatch[1]}`
          : url;
      if (preferServer === "newpipe" && !isPlaylist && videoMatch?.[1]) {
        data = await scrapeYouTubeNewPipe(targetYouTubeUrl);
      } else {
      if (isPlaylist) {
        setYouTubeSource("gg");
      } else {
        if (preferServer === "server1") setYouTubeSource("gg");
        else if (preferServer === "server2") setYouTubeSource("mobi");
        else setYouTubeSource(null);
      }
      data = await scrapeYouTube(targetYouTubeUrl);
      if (data && data.requireSource) {
        confirmTitle.textContent =
          translations[currentLang]["label-choose-server"] || "Choose Server";
        confirmMessage.textContent = t("server-desc-youtube");
        if (cancelConfirmBtn) {
          cancelConfirmBtn.textContent = t("btn-server-2");
          cancelConfirmBtn.style.color = "";
        }
        if (okConfirmBtn) {
          okConfirmBtn.textContent = t("btn-server-1");
          okConfirmBtn.style.color = "";
          okConfirmBtn.classList.add("neutral-btn");
        }
        confirmOverlay.classList.remove("hidden");
        confirmOverlay.style.display = "flex";
        const chosen = await new Promise((resolve) => {
          confirmOverlay._onDismissOutside = () => {
            hideConfirm();
            resolve("gg");
          };
          okConfirmBtn.onclick = () => {
            confirmOverlay._onDismissOutside = null;
            hideConfirm();
            resolve("gg");
          };
          cancelConfirmBtn.onclick = () => {
            confirmOverlay._onDismissOutside = null;
            hideConfirm();
            resolve("mobi");
          };
        });
        setYouTubeSource(chosen);
        data = await scrapeYouTube(targetYouTubeUrl);
      }
      }
    } else if (
      url.includes("twitter.com") ||
      /(?:^|[/.])x\.com(?:[/?#:]|$)/i.test(url) ||
      url.includes("fixupx.com") ||
      url.includes("fxtwitter.com") ||
      url.includes("vxtwitter.com")
    ) {
      if (preferServer === "server1") setTwitterSource("tvd");
      else if (preferServer === "server2") setTwitterSource("savetwt");
      else setTwitterSource(null);
      data = await scrapeTwitter(url);
      if (data && data.requireSource) {
        confirmTitle.textContent =
          translations[currentLang]["label-choose-server"] || "Choose Server";
        confirmMessage.textContent = t("server-desc-twitter");
        if (cancelConfirmBtn) {
          cancelConfirmBtn.textContent = t("btn-server-2");
          cancelConfirmBtn.style.color = "";
        }
        if (okConfirmBtn) {
          okConfirmBtn.textContent = t("btn-server-1");
          okConfirmBtn.style.color = "";
          okConfirmBtn.classList.add("neutral-btn");
        }
        confirmOverlay.classList.remove("hidden");
        confirmOverlay.style.display = "flex";
        const chosen = await new Promise((resolve) => {
          confirmOverlay._onDismissOutside = () => {
            hideConfirm();
            resolve("tvd");
          };
          okConfirmBtn.onclick = () => {
            confirmOverlay._onDismissOutside = null;
            hideConfirm();
            resolve("tvd");
          };
          cancelConfirmBtn.onclick = () => {
            confirmOverlay._onDismissOutside = null;
            hideConfirm();
            resolve("savetwt");
          };
        });
        setTwitterSource(chosen);
        data = await scrapeTwitter(url);
      }
    } else if (url.includes("spotify.com")) {
      if (preferServer === "server1") setSpotifySource("spotidown");
      else if (preferServer === "server2") setSpotifySource("soundloaders");
      else setSpotifySource(null);
      data = await scrapeSpotify(url);
      if (data && data.requireSource) {
        confirmTitle.textContent =
          translations[currentLang]["label-choose-server"] || "Choose Server";
        confirmMessage.textContent = t("server-desc-spotify");
        if (cancelConfirmBtn) {
          cancelConfirmBtn.textContent = t("btn-server-2");
          cancelConfirmBtn.style.color = "";
        }
        if (okConfirmBtn) {
          okConfirmBtn.textContent = t("btn-server-1");
          okConfirmBtn.style.color = "";
          okConfirmBtn.classList.add("neutral-btn");
        }
        confirmOverlay.classList.remove("hidden");
        confirmOverlay.style.display = "flex";
        const chosen = await new Promise((resolve) => {
          confirmOverlay._onDismissOutside = () => {
            hideConfirm();
            resolve("spotidown");
          };
          okConfirmBtn.onclick = () => {
            confirmOverlay._onDismissOutside = null;
            hideConfirm();
            resolve("spotidown");
          };
          cancelConfirmBtn.onclick = () => {
            confirmOverlay._onDismissOutside = null;
            hideConfirm();
            resolve("soundloaders");
          };
        });
        setSpotifySource(chosen);
        data = await scrapeSpotify(url);
      }
    } else if (url.includes("pinterest.com") || url.includes("pin.it")) {
      data = await scrapePinterest(url);
    } else if (url.includes("music.apple.com")) {
      data = await scrapeAppleMusic(url);
    } else if (url.includes("facebook.com") || url.includes("fb.watch")) {
      data = await scrapeFacebook(url);
    } else if (
      url.includes("xiaohongshu.com") ||
      url.includes("rednote.com") ||
      url.includes("xhslink.com") ||
      url.includes("xhslink.cn")
    ) {
      data = await scrapeRedNote(url);
    } else if (url.includes("douyin.com")) {
      // Combined resolver: official watermark MP4 + standard downloads
      data = await scrapeDouyinCombined(url);
    } else if (
      url.includes("bilibili.com") ||
      url.includes("b23.tv") ||
      url.includes("bili.im") ||
      url.includes("bilibili.tv")
    ) {
      data = await scrapeBilibili(url);
    } else if (url.includes("threads.net") || url.includes("threads.com")) {
      data = await scrapeThreads(url);
    } else if (url.includes("bandcamp.com")) {
      data = await scrapeBandcamp(url);
    } else if (url.includes("pixiv.net")) {
      data = await scrapePixiv(url);
    } else if (url.includes("reddit.com") || url.includes("redd.it")) {
      data = await scrapeReddit(url);
    } else if (
      url.includes("terabox") ||
      url.includes("1024tera") ||
      url.includes("nephobox") ||
      url.includes("4funbox") ||
      url.includes("mirrobox") ||
      url.includes("momerybox") ||
      url.includes("tibibox")
    ) {
      data = await scrapeTeraBox(url);
    } else {
      data = { status: false, message: "URL not supported yet." };
    }

    if (analyzeCancelled) {
      downloadBtn.removeEventListener("click", cancelAnalyzeHandler);
      return;
    }

    if (data && data.status) {
      downloadBtn.removeEventListener("click", cancelAnalyzeHandler);
      const history = JSON.parse(localStorage.getItem("mori_history") || "[]");
      const existing = history.find(
        (item) => cleanUrl(item.url) === cleanUrl(url),
      );
      if (existing && existing.localFiles && existing.localFiles.length > 0) {
        for (const dl of data.result.downloads) {
          const match = existing.localFiles.find((lf) => lf.type === dl.type);
          if (match && Filesystem) {
            try {
              const uriObj = await Filesystem.getUri({
                path: match.path,
                directory: "EXTERNAL_STORAGE",
              }).catch(() => null);
              if (uriObj && uriObj.uri) {
                dl.localUrl = window.Capacitor.convertFileSrc(uriObj.uri);
              }
            } catch (e) {
              console.warn(
                "Local file listed in history but not found on disk:",
                match.path,
              );
            }
          }
        }
      }

      saveToHistory(data.result, url);
      const state = renderResult(data.result, url);
      if (state) {
        setSlideData(state.slideData || []);
        setCurrentSlideIndex(state.currentSlideIndex || 0);
      }
      hideLoader();

      // Auto-Clear Input Box
      autoClearInputBox();

      // Auto Download Link if enabled
      if (localStorage.getItem("mori_auto_download") === "true") {
        setTimeout(() => {
          const dlBtn = document.querySelector(
            "#resultSection .dl-item, #resultSection .btn-download, #resultSection .dl-btn, #resultSection [data-url]",
          );
          if (dlBtn) dlBtn.click();
        }, 500);
      }
    } else {
      downloadBtn.removeEventListener("click", cancelAnalyzeHandler);
      const errMsg = data?.message || "Unknown error occurred.";
      handleScrapeError(data, data?.statusCode);
      if (data?.ytError) {
        // NewPipe-style error dialog: clean message only, debug to console
        if (Array.isArray(data.ytDebug) && data.ytDebug.length) {
          console.warn("[YouTube] resolver failures:", data.ytDebug);
        }
        showInfoModal(
          translations[currentLang]["label-error"] || "Error",
          errMsg,
        );
      }
      if (loaderText)
        loaderText.textContent =
          translations[currentLang]["label-error"] + ": " + errMsg;
      hideLoader(3000);
      if (supportedSection) supportedSection.classList.remove("hidden");
      autoClearInputBox();
    }
  } catch (err) {
    downloadBtn.removeEventListener("click", cancelAnalyzeHandler);
    if (err._isCancelled) {
      // Silent cancel — already handled by cancelAnalyzeHandler
    } else {
      console.error("[CRITICAL] Download Flow Error:", err);
      if (loaderText)
        loaderText.textContent =
          translations[currentLang]["label-fatal"] + ": " + err.message;
      showToast(
        translations[currentLang]["label-fatal-error"] + ": " + err.message,
      );
      hideLoader(5000);
      if (supportedSection) supportedSection.classList.remove("hidden");
      autoClearInputBox();
    }
  }

  downloadBtn.classList.remove("is-cancelling");
  downloadBtn.disabled = false;
  downloadBtn.textContent = translations[currentLang]["btn-analyze"];
});
