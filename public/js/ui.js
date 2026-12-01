// ui.js — history rendering + shared UI state + re-exports
import { truncate, triggerHaptic, Filesystem, showToast } from "./utils/index.js";
import { t } from "./i18n/index.js";
import { showConfirm } from "./modules/modals.js";
import {
  getDownloadLog,
  retryDownloadRecord,
  normalizeSourceUrl,
} from "./modules/downloadLog.js";
import {
  currentLang,
  isEditingHistory,
  setIsEditingHistory,
  setCurrentLang,
  setCurrentSlideIndex,
  setSlideData,
} from "./modules/core.js";

// Escape HTML to prevent XSS from scraped titles
export function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// State lives in core.js (shared across modules)

export function setUIState(state) {
  if (state.currentLang) setCurrentLang(state.currentLang);
  if (state.isEditingHistory !== undefined)
    setIsEditingHistory(state.isEditingHistory);
  if (state.currentSlideIndex !== undefined)
    setCurrentSlideIndex(state.currentSlideIndex);
  if (state.slideData !== undefined) setSlideData(state.slideData);
}

let historyObserver = null;
const BATCH_SIZE = 25;

// Download-log status lookup for history cards (merged display)
let logBySrc = new Map();
let logByTitle = new Map();

function normLogTitle(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function rebuildLogIndex() {
  logBySrc = new Map();
  logByTitle = new Map();
  for (const r of getDownloadLog()) {
    const src = r.sourceUrl ? normalizeSourceUrl(r.sourceUrl) : "";
    if (src && !logBySrc.has(src)) logBySrc.set(src, r);
    const tk = normLogTitle(r.title);
    if (tk && !logByTitle.has(tk)) logByTitle.set(tk, r);
  }
}

function logRecordForHistoryItem(item) {
  const src = normalizeSourceUrl(item?.sourceUrl || item?.url || "");
  if (src && logBySrc.has(src)) return logBySrc.get(src);
  const tk = normLogTitle(item?.title);
  if (tk && logByTitle.has(tk)) return logByTitle.get(tk);
  return null;
}

// History multi-select state (edit mode)
const historySelected = new Set();
let lastRenderedHistory = [];
let lastHistoryCbs = null;

function updateHistoryBatchBar() {
  const bar = document.getElementById("historyActions");
  if (!bar) return;
  const delBtn = bar.querySelector(".hist-delsel-btn");
  const selBtn = bar.querySelector(".hist-selall-btn");
  const count = historySelected.size;
  const total = lastRenderedHistory.length;
  if (delBtn) {
    delBtn.disabled = count === 0;
    delBtn.textContent = `${t("history-delete-selected") || "Delete Selected"} (${count})`;
  }
  if (selBtn) {
    const allSelected = total > 0 && count >= total;
    selBtn.textContent = allSelected
      ? t("history-deselect-all") || "Deselect All"
      : t("history-select-all") || "Select All";
  }
}

function toggleHistorySelectAll() {
  const total = lastRenderedHistory.length;
  if (total === 0) return;
  if (historySelected.size >= total) {
    historySelected.clear();
  } else {
    historySelected.clear();
    for (const h of lastRenderedHistory) {
      if (h && h.url) historySelected.add(h.url);
    }
  }
  if (lastHistoryCbs) {
    renderHistory(lastHistoryCbs.onItemClick, lastHistoryCbs.onDeleteClick);
  }
}

async function deleteSelectedHistoryItems() {
  const urls = new Set(historySelected);
  if (!urls.size) return;
  const hist = JSON.parse(localStorage.getItem("mori_history") || "[]");
  const removed = hist.filter((h) => h && urls.has(h.url));
  if (!removed.length) {
    historySelected.clear();
    if (lastHistoryCbs) {
      renderHistory(lastHistoryCbs.onItemClick, lastHistoryCbs.onDeleteClick);
    }
    return;
  }
  showConfirm(
    t("btn-delete") || "Delete",
    `${t("history-delete-selected-confirm") || "Delete selected items?"} (${removed.length})`,
    async () => {
      const thumbs = [];
      for (const item of removed) {
        thumbs.push(item.thumbnail, item.localThumbnail);
        for (const f of item.localFiles || []) thumbs.push(f.thumbnail);
      }
      for (const th of thumbs) {
        if (th && th.startsWith("thumb_") && Filesystem) {
          try {
            await Filesystem.deleteFile({ path: th, directory: "CACHE" });
          } catch (_) {}
        }
      }
      const remaining = hist.filter((h) => !(h && urls.has(h.url)));
      localStorage.setItem("mori_history", JSON.stringify(remaining));
      historySelected.clear();
      if (lastHistoryCbs) {
        renderHistory(lastHistoryCbs.onItemClick, lastHistoryCbs.onDeleteClick);
      }
    },
  );
}

function createHistoryCard(
  item,
  activeUrl,
  isEditingHistory,
  onItemClick,
  onDeleteClick,
) {
  const card = document.createElement("div");
  card.className = `history-item ${item.favorite ? "is-favorite" : ""}`;

  // Check if this item is currently being downloaded
  const isDownloading =
    activeUrl &&
    (item.url === activeUrl ||
      (item.sourceUrl && item.sourceUrl === activeUrl) ||
      activeUrl.includes(item.url) ||
      (item.url && activeUrl && item.url.includes(activeUrl)));

  const defaultPlaceholder =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='%23888'%3E%3Cpath d='M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z'/%3E%3C/svg%3E";
  const isDataSaver = localStorage.getItem("mori_data_saver") === "true";
  let thumbSrc = isDataSaver ? defaultPlaceholder : null;

  if (!isDataSaver) {
    const isValidThumb = (t) =>
      typeof t === "string" &&
      t.length > 0 &&
      (!t.startsWith("thumb_") || t.includes("/"));

    if (isValidThumb(item.localThumbnail)) {
      thumbSrc = item.localThumbnail;
    } else if (item.localFiles && item.localFiles.length > 0) {
      const first = item.localFiles[0];
      const isImg =
        first.type === "IMAGE" ||
        /\.(jpe?g|png|webp|gif|bmp)$/i.test(first.path || first.uri || "");
      if (isValidThumb(first.thumbnail)) {
        thumbSrc = first.thumbnail;
      } else if (isImg) {
        thumbSrc = first.uri || first.path;
      } else if (isValidThumb(item.thumbnail) && navigator.onLine) {
        thumbSrc = item.thumbnail;
      }
    } else if (item.localUri) {
      if (/\.(jpe?g|png|webp|gif|bmp)$/i.test(item.localUri)) {
        thumbSrc = item.localUri;
      } else if (isValidThumb(item.thumbnail) && navigator.onLine) {
        thumbSrc = item.thumbnail;
      }
    } else if (isValidThumb(item.thumbnail)) {
      thumbSrc = item.thumbnail;
    }

    if (
      thumbSrc &&
      !thumbSrc.startsWith("http") &&
      !thumbSrc.startsWith("data:") &&
      !thumbSrc.startsWith("blob:") &&
      !thumbSrc.startsWith("capacitor:")
    ) {
      if (window.Capacitor?.convertFileSrc) {
        let raw = thumbSrc;
        if (raw.includes("_capacitor_file_")) {
          raw = raw.substring(raw.indexOf("_capacitor_file_") + 16);
        }
        if (!raw.startsWith("file://")) {
          if (
            !raw.startsWith("/") &&
            window.Capacitor.getPlatform?.() === "android"
          ) {
            raw = "/storage/emulated/0/" + raw;
          }
          raw = "file://" + (raw.startsWith("/") ? raw : "/" + raw);
        }
        thumbSrc = window.Capacitor.convertFileSrc(raw);
      }
    }
  }

  if (!thumbSrc) thumbSrc = defaultPlaceholder;

  const fallbackUrl = item.thumbnail || defaultPlaceholder;

  card.innerHTML = `
    <div class="history-thumb-container">
        <img src="${escapeHtml(thumbSrc)}" alt="" class="hist-img" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src='${escapeHtml(fallbackUrl)}';">
        ${item.localFiles && item.localFiles.length > 1 ? `<div class="multi-indicator">${item.localFiles.length}</div>` : ""}
        ${isDownloading ? `<div class="hist-downloading-overlay"><div class="hist-dl-spinner"></div></div>` : ""}
    </div>
    <div class="history-info">
        <div class="history-title-row">
            <h3>${escapeHtml(item.title || "")}</h3>
            ${
              isEditingHistory
                ? ""
                : `<button class="hist-rename-btn" data-url="${escapeHtml(item.url)}" aria-label="${escapeHtml(t("aria-rename-title") || "Rename")}" title="${escapeHtml(t("aria-rename-title") || "Rename")}">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>
                  </button>`
            }
        </div>
        <p>${new Date(item.timestamp).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}${(() => {
          const rec = logRecordForHistoryItem(item);
          if (!rec) return "";
          const cls = rec.skipped ? "skip" : rec.success ? "ok" : "fail";
          const label = rec.skipped
            ? t("dl-status-skipped") || "Skipped"
            : rec.success
              ? t("dl-status-success") || "Success"
              : t("dl-status-failed") || "Failed";
          const retryBtn =
            !rec.success && !rec.skipped
              ? ` <button type="button" class="hist-retry-btn" data-rec="${escapeHtml(rec.id)}">${escapeHtml(t("dl-retry") || "Retry")}</button>`
              : "";
          return ` <span class="hist-dl-status ${cls}">${escapeHtml(label)}</span>${retryBtn}`;
        })()}</p>
    </div>
    ${
      isEditingHistory
        ? `<button class="hist-check-btn ${historySelected.has(item.url) ? "on" : ""}" data-url="${escapeHtml(item.url)}" aria-label="Select">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>
          </button>`
        : `<button class="hist-fav-btn ${item.favorite ? "active" : ""}" data-url="${escapeHtml(item.url)}" aria-label="Favorite" title="${item.favorite ? "Favorited" : "Favorite"}">
            <svg class="heart-icon" viewBox="0 0 24 24" width="18" height="18" fill="${item.favorite ? "#ff3b5c" : "none"}" stroke="${item.favorite ? "#ff3b5c" : "currentColor"}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
            </svg>
          </button>`
    }
  `;

  const favBtn = card.querySelector(".hist-fav-btn");
  if (favBtn) {
    favBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (typeof window.toggleMoriFavorite === "function") {
        window.toggleMoriFavorite(item.url);
      }
    });
  }

  const renameBtn = card.querySelector(".hist-rename-btn");
  if (renameBtn) {
    renameBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      const h3 = card.querySelector(".history-title-row h3");
      if (!h3 || h3.querySelector("input, textarea")) return;
      const original = item.title || "";
      const input = document.createElement("textarea");
      input.className = "title-edit-input history-title-input";
      input.dir = "auto";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.enterKeyHint = "done";
      input.setAttribute(
        "aria-label",
        t("aria-rename-title") || "Rename",
      );
      input.value = original;
      input.maxLength = 120;
      h3.textContent = "";
      h3.appendChild(input);
      const autoGrow = () => {
        input.style.height = "auto";
        input.style.height = input.scrollHeight + "px";
      };
      input.addEventListener("input", autoGrow);
      input.focus();
      input.select();
      autoGrow();

      const commit = () => {
        const next = input.value.replace(/\s*\n\s*/g, " ").trim();
        if (next && next !== original) {
          item.title = next;
          try {
            const hist = JSON.parse(
              localStorage.getItem("mori_history") || "[]",
            );
            let matched = false;
            for (const h of hist) {
              if (h && h.url === item.url) {
                h.title = next;
                matched = true;
              }
            }
            if (matched) {
              localStorage.setItem("mori_history", JSON.stringify(hist));
              window.dispatchEvent(
                new CustomEvent("mori_history_updated"),
              );
              // Auto-refresh so status badge/title stay in sync
              rebuildLogIndex();
              if (lastHistoryCbs) {
                renderHistory(
                  lastHistoryCbs.onItemClick,
                  lastHistoryCbs.onDeleteClick,
                );
              }
            }
          } catch (_) {}
        }
        h3.textContent = item.title || original;
      };
      input.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          input.blur();
        } else if (ev.key === "Escape") {
          input.value = original;
          input.blur();
        }
      });
      input.addEventListener("blur", commit);
    });
  }

  const retryBtn = card.querySelector(".hist-retry-btn");
  if (retryBtn) {
    retryBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      e.preventDefault();
      const rec = getDownloadLog().find((r) => r && r.id === retryBtn.dataset.rec);
      if (!rec) return;
      retryBtn.disabled = true;
      try {
        const res = await retryDownloadRecord(rec);
        showToast?.(res?.success ? (t("dl-retry-success") || "Retry started") : (t("dl-retry-fail") || "Retry failed"), "info");
      } catch (_) {
        showToast?.(t("dl-retry-fail") || "Retry failed", "error");
      } finally {
        rebuildLogIndex();
        if (lastHistoryCbs) {
          renderHistory(lastHistoryCbs.onItemClick, lastHistoryCbs.onDeleteClick);
        }
      }
    });
  }

  if (!isEditingHistory) {
    let pressTimer = null;
    let isLongPress = false;
    let startX = 0;
    let startY = 0;

    const startPress = (e) => {
      if (
        e.target.closest(
          ".hist-fav-btn, .delete-item-btn, .hist-rename-btn, input, textarea",
        )
      )
        return;
      isLongPress = false;
      try {
        window.getSelection()?.removeAllRanges();
      } catch (_) {}
      if (e.touches && e.touches[0]) {
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
      }
      pressTimer = setTimeout(() => {
        isLongPress = true;
        try {
          window.getSelection()?.removeAllRanges();
        } catch (_) {}
        triggerHaptic();
        onDeleteClick(item.url);
      }, 500);
    };

    const cancelPress = () => {
      if (pressTimer) {
        clearTimeout(pressTimer);
        pressTimer = null;
      }
    };

    const movePress = (e) => {
      if (e.touches && e.touches[0]) {
        const dx = Math.abs(e.touches[0].clientX - startX);
        const dy = Math.abs(e.touches[0].clientY - startY);
        if (dx > 10 || dy > 10) {
          cancelPress();
        }
      }
    };

    card.addEventListener("touchstart", startPress, { passive: true });
    card.addEventListener("touchend", cancelPress);
    card.addEventListener("touchmove", movePress, { passive: true });
    card.addEventListener("touchcancel", cancelPress);

    card.addEventListener("mousedown", (e) => {
      if (e.button === 0) startPress(e);
    });
    card.addEventListener("mouseup", cancelPress);
    card.addEventListener("mouseleave", cancelPress);
    card.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    card.addEventListener("click", (e) => {
      if (
        e.target.closest(
          ".hist-fav-btn, .delete-item-btn, .hist-rename-btn, input, textarea",
        )
      )
        return;
      if (isLongPress) {
        e.preventDefault();
        e.stopPropagation();
        isLongPress = false;
        return;
      }
      onItemClick(item);
    });
  } else {
    if (historySelected.has(item.url)) card.classList.add("hist-selected");
    card.classList.add("hist-selectable");
    card.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      const url = item.url;
      const checkBtn = card.querySelector(".hist-check-btn");
      if (historySelected.has(url)) {
        historySelected.delete(url);
      } else {
        historySelected.add(url);
      }
      const on = historySelected.has(url);
      card.classList.toggle("hist-selected", on);
      checkBtn?.classList.toggle("on", on);
      triggerHaptic?.();
      updateHistoryBatchBar();
    });
  }

  return card;
}

export function renderHistory(onItemClick, onDeleteClick) {
  if (typeof window.checkAndMergePendingHistorySync === "function") {
    window.checkAndMergePendingHistorySync();
  }
  const rawHistory = JSON.parse(localStorage.getItem("mori_history") || "[]");
  lastHistoryCbs = { onItemClick, onDeleteClick };
  // Sort favorites to the top (most recently favorited first), then non-favorites
  const history = [...rawHistory].sort((a, b) => {
    if (a.favorite && !b.favorite) return -1;
    if (!a.favorite && b.favorite) return 1;
    if (a.favorite && b.favorite) {
      return (
        (b.favTimestamp || b.timestamp || 0) -
        (a.favTimestamp || a.timestamp || 0)
      );
    }
    return 0;
  });
  lastRenderedHistory = history;
  rebuildLogIndex();
  if (!isEditingHistory) historySelected.clear();

  const historyPage = document.getElementById("historyPage");
  const editHistoryBtn = document.getElementById("editHistoryBtn");
  const historyActions = document.getElementById("historyActions");
  if (!historyPage) return;
  const activeUrl = window._moriActiveDownloadUrl || null;

  const dlStatsEl = document.getElementById("historyDlStatsVal");
  const historyStatsEl = document.getElementById("historyItemsCountVal");
  if (dlStatsEl) {
    const storedCount = parseInt(
      localStorage.getItem("mori_dl_count") || "0",
      10,
    );
    const count = Math.max(storedCount, history.length);
    dlStatsEl.textContent = count.toLocaleString();
  }
  if (historyStatsEl) {
    historyStatsEl.textContent = history.length.toLocaleString();
  }

  const emptyState = historyPage.querySelector(".empty-state");
  let list = historyPage.querySelector(".history-list");
  if (list) list.remove();

  if (historyObserver) {
    historyObserver.disconnect();
    historyObserver = null;
  }

  if (history.length === 0) {
    setIsEditingHistory(false);
    emptyState?.classList.remove("hidden");
    editHistoryBtn?.classList.add("hidden");
    historyActions?.classList.add("hidden");
    return;
  }

  emptyState?.classList.add("hidden");
  if (isEditingHistory) {
    editHistoryBtn?.classList.add("hidden");
    historyActions?.classList.remove("hidden");
    if (historyActions && !historyActions.querySelector(".hist-selall-btn")) {
      const selAllBtn = document.createElement("button");
      selAllBtn.className = "clear-all-btn hist-selall-btn";
      selAllBtn.type = "button";
      selAllBtn.addEventListener("click", toggleHistorySelectAll);
      const delSelBtn = document.createElement("button");
      delSelBtn.className = "clear-all-btn hist-delsel-btn";
      delSelBtn.type = "button";
      delSelBtn.disabled = true;
      delSelBtn.addEventListener("click", deleteSelectedHistoryItems);
      historyActions.insertBefore(selAllBtn, historyActions.firstChild);
      historyActions.insertBefore(
        delSelBtn,
        historyActions.children[1] || null,
      );
    }
    updateHistoryBatchBar();
  } else {
    editHistoryBtn?.classList.remove("hidden");
    historyActions?.classList.add("hidden");
  }

  list = document.createElement("div");
  list.className = "history-list";

  let renderedIndex = 0;
  let sentinel = null;

  const renderBatch = () => {
    const end = Math.min(renderedIndex + BATCH_SIZE, history.length);
    for (let i = renderedIndex; i < end; i++) {
      list.appendChild(
        createHistoryCard(
          history[i],
          activeUrl,
          isEditingHistory,
          onItemClick,
          onDeleteClick,
        ),
      );
    }
    renderedIndex = end;

    if (renderedIndex < history.length) {
      if (!sentinel) {
        sentinel = document.createElement("div");
        sentinel.className = "history-sentinel";
        sentinel.style.height = "20px";
        if (typeof IntersectionObserver !== "undefined") {
          historyObserver = new IntersectionObserver(
            (entries) => {
              if (entries[0]?.isIntersecting) {
                renderBatch();
              }
            },
            { rootMargin: "300px" },
          );
          historyObserver.observe(sentinel);
        }
      }
      list.appendChild(sentinel);
    } else if (sentinel) {
      sentinel.remove();
      if (historyObserver) {
        historyObserver.disconnect();
        historyObserver = null;
      }
    }
  };

  renderBatch();
  historyPage.appendChild(list);
}

// Re-exports for backward compatibility with importers
export {
  setCurrentLang,
  setCurrentSlideIndex,
  setSlideData,
} from "./modules/core.js";
export {
  updateSliderUI,
  renderResult,
  renderMediaSlides,
} from "./ui/result.js";
export { showModal } from "./ui/resultModal.js";
export {
  startNativeDownload,
  cancelCurrentDownload,
} from "./ui/nativeDownload.js";
