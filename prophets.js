/* ============================================================
   prophets.js — Prophets e-Reader Engine for ذَكِّرْ
   ============================================================ */

(function () {
  "use strict";

  // ── State ──────────────────────────────────────────────────
  var prophetsIndex = null;
  var prophetsCache = new Map(); // slug → full JSON
  var currentProphet = null; // currently open prophet JSON
  var currentChapterIdx = 0;
  var readerFontSize = 19; // px
  var readerLineHeight = "comfort"; // "comfort" | "spacious"
  var readerTheme = "default"; // "default" | "oled" | "sepia"
  var chapterDrawerOpen = false;
  var typoPanelOpen = false;
  var scrollHandler = null; // stored reference for cleanup

  var LS_FONT = "tazkeer_prophets_fontSize";
  var LS_LINE = "tazkeer_prophets_lineHeight";
  var LS_THEME = "tazkeer_prophets_theme";
  var LS_POS_PFX = "tazkeer_prophet_pos_";
  var LS_READ_PFX = "tazkeer_prophet_read_"; // slug → JSON array of read chapter indices
  var LS_BOOKMARK_PFX = "tazkeer_prophet_bm_"; // slug → { chapterIdx, scrollY, timestamp }

  // ── Read Tracking Helpers ─────────────────────────────────
  function getReadChapters(slug) {
    try {
      if (window.SafeStorage) {
        var res = window.SafeStorage.getJSON(LS_READ_PFX + slug);
        if (Array.isArray(res)) return res;
      }
      var stored = localStorage.getItem(LS_READ_PFX + slug);
      if (stored) return JSON.parse(stored);
    } catch (e) { /* ignore */ }
    return [];
  }

  function markChapterRead(slug, chapterIdx) {
    var read = getReadChapters(slug);
    if (read.indexOf(chapterIdx) === -1) {
      read.push(chapterIdx);
      if (window.SafeStorage) {
        window.SafeStorage.setJSON(LS_READ_PFX + slug, read);
      } else {
        try {
          localStorage.setItem(LS_READ_PFX + slug, JSON.stringify(read));
        } catch (e) {}
      }
    }
    return read;
  }

  function isChapterRead(slug, chapterIdx) {
    return getReadChapters(slug).indexOf(chapterIdx) !== -1;
  }

  function isStoryComplete(slug, totalChapters) {
    var read = getReadChapters(slug);
    return read.length >= totalChapters;
  }

  function fetchJsonWithTimeout(url, timeoutMs) {
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var timer = null;
    if (controller) {
      timer = setTimeout(function () {
        try { controller.abort(); } catch (e) {}
      }, timeoutMs || 10000);
    }
    return fetch(url, controller ? { signal: controller.signal } : undefined)
      .then(function (r) {
        if (!r || !r.ok) {
          throw new Error("HTTP " + (r ? r.status : 0));
        }
        return r.json();
      })
      .finally(function () {
        if (timer) clearTimeout(timer);
      });
  }

  // ── Bootstrap ──────────────────────────────────────────────
  window.initProphetsTab = function () {
    var container = document.getElementById("prophetsPageContent");
    if (!container) return;

    // Ensure reader body classes are cleared when showing the prophets grid
    clearReaderBodyClasses();

    // Load saved reader preferences
    var savedFont = window.SafeStorage ? window.SafeStorage.get(LS_FONT) : localStorage.getItem(LS_FONT);
    if (savedFont) readerFontSize = Math.max(15, Math.min(30, parseInt(savedFont, 10) || 19));
    var savedLine = window.SafeStorage ? window.SafeStorage.get(LS_LINE) : localStorage.getItem(LS_LINE);
    if (savedLine === "spacious" || savedLine === "comfort") readerLineHeight = savedLine;
    var savedTheme = window.SafeStorage ? window.SafeStorage.get(LS_THEME) : localStorage.getItem(LS_THEME);
    if (savedTheme === "default" || savedTheme === "oled" || savedTheme === "sepia") readerTheme = savedTheme;

    if (Array.isArray(prophetsIndex) && prophetsIndex.length > 0) {
      renderGrid(container);
    } else {
      container.innerHTML =
        '<div class="prophets-loader"><div class="prophets-spinner"></div><span>جارٍ تحميل قائمة الأنبياء...</span></div>';
      fetchJsonWithTimeout("data/prophets-index.json", 10000)
        .then(function (data) {
          if (!Array.isArray(data) || data.length === 0) {
            throw new Error("Invalid prophets index");
          }
          prophetsIndex = data;
          renderGrid(container);
        })
        .catch(function () {
          container.innerHTML =
            '<div class="prophets-error"><i class="fas fa-wifi"></i><p>تعذّر تحميل قائمة الأنبياء حالياً. تأكّد من اتصالك بالإنترنت ثم أعد المحاولة.</p><button class="prophets-retry-btn" onclick="initProphetsTab()">إعادة المحاولة</button></div>';
        });
    }
  };

  // ── Grid View ──────────────────────────────────────────────
  var ULU_AZM = ["nuh", "ibrahim", "musa", "isa", "muhammad"];
  var prophetsFilter = "all";

  function arDigit(value) {
    if (window.TazkeerUtils && typeof window.TazkeerUtils.toArabicDigits === "function") {
      return window.TazkeerUtils.toArabicDigits(value);
    }
    if (typeof window.toArabicDigits === "function") {
      return window.toArabicDigits(value);
    }
    return convertToArabicNum(value);
  }

  function formatProphetCount(count, unitKey) {
    if (window.TazkeerUtils && typeof window.TazkeerUtils.formatArabicCount === "function") {
      return window.TazkeerUtils.formatArabicCount(count, unitKey);
    }
    return arDigit(count);
  }

  function formatProphetUnitLabel(count, unitKey) {
    if (window.TazkeerUtils && typeof window.TazkeerUtils.formatArabicUnitLabel === "function") {
      return window.TazkeerUtils.formatArabicUnitLabel(count, unitKey);
    }
    return "";
  }

  function shortName(name) {
    return String(name || "")
      .replace(/\s*عليه\s+السلام\s*$/, "")
      .replace(/\s*صلى\s+الله\s+عليه\s+وسلم\s*$/, "")
      .replace(/\s*ﷺ\s*$/, "")
      .trim();
  }

  function formatProphetDisplayName(prophet) {
    var base = shortName(prophet && prophet.name);
    var isMuhammad =
      (prophet && prophet.slug === "muhammad") ||
      String((prophet && prophet.name) || "").indexOf("ﷺ") !== -1;
    return base + (isMuhammad ? " <em>ﷺ</em>" : " <em>عليه السلام</em>");
  }

  function normalizeText(text) {
    if (window.TazkeerUtils && typeof window.TazkeerUtils.normalizeArabic === "function") {
      return window.TazkeerUtils.normalizeArabic(text);
    }
    return String(text || "")
      .replace(/[\u064B-\u0652\u0670\u0640]/g, "")
      .replace(/[أإآٱ]/g, "ا")
      .replace(/ى/g, "ي")
      .replace(/ة/g, "ه")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function readSavedPosition(slug) {
    try {
      if (window.SafeStorage) {
        var safe = window.SafeStorage.getJSON(LS_POS_PFX + slug);
        if (safe && typeof safe === "object") return safe;
      }
      var raw = localStorage.getItem(LS_POS_PFX + slug);
      if (raw) return JSON.parse(raw);
    } catch (e) { /* ignore */ }
    return null;
  }

  function buildContinueCard() {
    var best = null;
    prophetsIndex.forEach(function (p) {
      if (!(p.chapterCount > 0)) return;
      var read = getReadChapters(p.slug);
      if (read.length >= p.chapterCount) return;
      var pos = readSavedPosition(p.slug);
      if (!pos) return;
      if (!best || (pos.timestamp || 0) > (best.pos.timestamp || 0)) {
        best = { prophet: p, pos: pos, readCount: read.length };
      }
    });
    if (!best) return "";

    var chap = parseInt(best.pos.chapterIdx || 0, 10) + 1;
    var total = best.prophet.chapterCount;
    var continuePct = Math.min(100, Math.round((chap / total) * 100));

    return (
      '<button class="pt-proph-continue" onclick="window._openProphet(\'' +
      best.prophet.slug +
      "', " +
      parseInt(best.pos.chapterIdx || 0, 10) +
      ')">' +
      '<span class="pt-proph-continue__ico"><i class="fas fa-book-open-reader"></i></span>' +
      '<span class="pt-proph-continue__body">' +
      '<span class="pt-proph-continue__label">أكمل القراءة</span>' +
      '<span class="pt-proph-continue__name">' +
      best.prophet.name +
      "</span>" +
      '<span class="pt-proph-continue__meta">الفصل ' +
      arDigit(chap) +
      " من " +
      arDigit(total) +
      "</span>" +
      "</span>" +
      '<span class="pt-proph-continue__chev"><i class="fas fa-chevron-left"></i></span>' +
      '<span class="pt-proph-continue__bar"><span style="width:' +
      continuePct +
      '%"></span></span>' +
      "</button>"
    );
  }

  function renderGrid(container) {
    var html = '<div class="pt-page pt-prophets">';

    // ── Top bar ──
    html +=
      '<div class="pt-topbar">' +
      '<div class="pt-topbar__titles">' +
      '<h1 class="pt-title">قصص الأنبياء</h1>' +
      '<span class="pt-sub">' +
      formatProphetCount(prophetsIndex.length, "prophet") +
      " — موثّقة من القرآن والسنة</span>" +
      "</div>" +
      '<div class="pt-topbar__actions">' +
      '<button class="pt-iconbtn" onclick="window.focusProphetSearch()" title="بحث" aria-label="بحث">' +
      '<i class="fas fa-magnifying-glass"></i></button>' +
      "</div>" +
      "</div>";

    // ── Continue reading ──
    html += buildContinueCard();

    // ── Search ──
    html +=
      '<div class="pt-proph-search">' +
      '<i class="fas fa-magnifying-glass"></i>' +
      '<input type="search" id="prophetSearchInput" placeholder="ابحث عن نبيّ أو قصة..." ' +
      'autocomplete="off" oninput="window.filterProphets(this.value)" />' +
      "</div>";

    // ── Filters ──
    var filters = [
      { key: "all", label: "الكل" },
      { key: "ulul", label: "أولو العزم" },
      { key: "done", label: "مكتملة" },
      { key: "unread", label: "لم تُقرأ" },
    ];
    html += '<div class="pt-proph-filters" id="prophetsFilters">';
    filters.forEach(function (f) {
      html +=
        '<button class="pt-chip' +
        (prophetsFilter === f.key ? " active" : "") +
        '" data-filter="' +
        f.key +
        '" onclick="window.setProphetsFilter(\'' +
        f.key +
        "')\">" +
        f.label +
        "</button>";
    });
    html += "</div>";

    // ── Cards ──
    html += '<div class="pt-proph-grid" id="prophetsGrid">';

    prophetsIndex.forEach(function (p, index) {
      var available = p.chapterCount > 0;
      var isUlul = ULU_AZM.indexOf(p.slug) !== -1;
      var storyComplete = available && isStoryComplete(p.slug, p.chapterCount);
      var readChapters = getReadChapters(p.slug);

      // Progress: chapter read tracking, with scroll fallback
      var pct = 0;
      if (readChapters.length > 0 && available) {
        pct = Math.round((readChapters.length / p.chapterCount) * 100);
      } else if (available) {
        var pos = readSavedPosition(p.slug);
        if (pos) {
          pct = Math.round(((pos.chapterIdx || 0) / p.chapterCount) * 100);
        }
      }
      pct = Math.max(0, Math.min(pct, 100));

      var iconHTML = '<i class="fas fa-book-open"></i>';
      if (p.icon) {
        if (p.icon.indexOf("<") === 0) {
          iconHTML = p.icon;
        } else if (p.icon.indexOf("fa-") !== -1) {
          iconHTML = '<i class="' + p.icon + '"></i>';
        } else {
          iconHTML = p.icon;
        }
      }

      var orderNo = arDigit(p.order || index + 1);

      html +=
        '<button class="pt-proph-row' +
        (available ? "" : " pt-proph-row--soon") +
        '"' +
        ' data-slug="' +
        p.slug +
        '"' +
        ' data-ulul="' +
        (isUlul ? "1" : "0") +
        '"' +
        ' data-done="' +
        (storyComplete ? "1" : "0") +
        '"' +
        ' data-read="' +
        (pct > 0 ? "1" : "0") +
        '"' +
        ' data-search="' +
        normalizeText(p.name + " " + p.title + " " + (p.brief || "")) +
        '"' +
        (available
          ? ' onclick="window._openProphet(\'' + p.slug + "')\""
          : " disabled") +
        ">";

      // Start-side icon tile
      html += '<span class="pt-proph-row__ico">' + iconHTML + "</span>";

      // Body: name + subtitle + meta pills
      html += '<span class="pt-proph-row__body">';
      html +=
        '<span class="pt-proph-row__head">' +
        '<span class="pt-proph-row__num">' +
        orderNo +
        "</span>" +
        '<span class="pt-proph-row__name">' +
        formatProphetDisplayName(p) +
        "</span>";

      // End side of the head line: completion check or «أولو العزم» badge
      if (storyComplete) {
        html +=
          '<span class="pt-proph-row__done" title="مكتملة"><i class="fas fa-check"></i></span>';
      } else if (isUlul) {
        html += '<span class="pt-proph-row__ulul">أولو العزم</span>';
      }
      html += "</span>";

      if (p.title) {
        html +=
          '<span class="pt-proph-row__title">' + p.title + "</span>";
      }
      html += '<span class="pt-proph-row__meta">';
      if (available) {
        if (p.chapterCount > 0) {
          html +=
            '<span class="pt-proph-row__pill">' +
            formatProphetCount(p.chapterCount, "chapter") +
            "</span>";
        }
        if (p.readingTimeMinutes) {
          html +=
            '<span class="pt-proph-row__pill"><i class="fas fa-clock"></i> ' +
            arDigit(p.readingTimeMinutes) +
            " د</span>";
        }
        if (p.quranMentions) {
          html +=
            '<span class="pt-proph-row__pill"><i class="fas fa-book-open"></i> ' +
            formatProphetCount(p.quranMentions, "mention") +
            "</span>";
        }
      } else {
        html += '<span class="pt-proph-row__pill">قريبًا</span>';
      }
      html += "</span>";
      html += "</span>";

      if (pct > 0) {
        html +=
          '<span class="pt-proph-row__progress"><span style="width:' +
          pct +
          '%"></span></span>';
      }

      html += "</button>";
    });

    html += "</div>";

    html +=
      '<div class="pt-proph-empty hidden" id="prophetsEmpty">' +
      '<span class="pt-proph-empty__ico"><i class="fas fa-magnifying-glass-minus"></i></span>' +
      '<p class="pt-proph-empty__title">لا توجد نتائج مطابقة</p>' +
      '<p class="pt-proph-empty__sub">جرّب كلمة أخرى أو غيّر الفلتر</p>' +
      '<button class="pt-proph-empty__btn" onclick="window.resetProphetsSearch()">عرض الكل</button>' +
      "</div>";

    html += "</div>";

    container.innerHTML = html;
    applyProphetsFilter();
  }

  /**
   * Apply the active filter chip + search query to the rendered cards.
   */
  function applyProphetsFilter() {
    var grid = document.getElementById("prophetsGrid");
    if (!grid) return;
    var input = document.getElementById("prophetSearchInput");
    var query = normalizeText(input ? input.value : "");
    var visible = 0;

    Array.prototype.forEach.call(grid.children, function (card) {
      var okFilter = true;
      if (prophetsFilter === "ulul") {
        okFilter = card.getAttribute("data-ulul") === "1";
      } else if (prophetsFilter === "done") {
        okFilter = card.getAttribute("data-done") === "1";
      } else if (prophetsFilter === "unread") {
        okFilter = card.getAttribute("data-read") !== "1";
      }
      var okQuery =
        !query || (card.getAttribute("data-search") || "").indexOf(query) !== -1;
      var show = okFilter && okQuery;
      card.classList.toggle("hidden", !show);
      if (show) visible++;
    });

    var empty = document.getElementById("prophetsEmpty");
    if (empty) empty.classList.toggle("hidden", visible !== 0);
  }

  window.filterProphets = function (value) {
    applyProphetsFilter();
  };

  window.focusProphetSearch = function () {
    var input = document.getElementById("prophetSearchInput");
    if (!input) return;
    input.scrollIntoView({ behavior: "smooth", block: "center" });
    input.focus();
  };

  window.resetProphetsSearch = function () {
    var input = document.getElementById("prophetSearchInput");
    if (input) input.value = "";
    prophetsFilter = "all";
    var wrap = document.getElementById("prophetsFilters");
    if (wrap) {
      Array.prototype.forEach.call(wrap.children, function (chip) {
        chip.classList.toggle("active", chip.getAttribute("data-filter") === "all");
      });
    }
    applyProphetsFilter();
    if (input) input.focus();
  };

  window.setProphetsFilter = function (key) {
    prophetsFilter = key || "all";
    var wrap = document.getElementById("prophetsFilters");
    if (wrap) {
      Array.prototype.forEach.call(wrap.children, function (chip) {
        chip.classList.toggle(
          "active",
          chip.getAttribute("data-filter") === prophetsFilter,
        );
      });
    }
    applyProphetsFilter();
  };

  // ── Open Prophet (lazy-load) ───────────────────────────────
  window._openProphet = function (slug, targetChapterIdx) {
    var container = document.getElementById("prophetsPageContent");
    if (!container) return;

    if (prophetsCache.has(slug)) {
      currentProphet = prophetsCache.get(slug);
      enterReader(container, targetChapterIdx);
      return;
    }

    container.innerHTML =
      '<div class="prophets-loader"><div class="prophets-spinner"></div><span>جارٍ تحميل القصة...</span></div>';

    fetchJsonWithTimeout("data/prophets/" + slug + ".json", 10000)
      .then(function (data) {
        if (!data || !Array.isArray(data.chapters) || data.chapters.length === 0) {
          throw new Error("Invalid prophet story");
        }
        prophetsCache.set(slug, data);
        currentProphet = data;
        enterReader(container, targetChapterIdx);
      })
      .catch(function () {
        container.innerHTML =
          '<div class="prophets-error"><i class="fas fa-wifi"></i><p>تعذّر تحميل القصة دون اتصال بالإنترنت. يرجى الاتصال والمحاولة مجدداً.</p><button class="prophets-retry-btn" onclick="window._openProphet(\'' +
          slug +
          '\')">إعادة المحاولة</button><button class="prophets-retry-btn prophets-retry-secondary" onclick="initProphetsTab()">العودة</button></div>';
      });
  };

  // ── Auto-Hiding Chrome & Reader Helpers ───────────────────
  var lastScrollY = 0;
  var isChromeHidden = false;

  var ARABIC_ORDINALS = [
    "الأول",
    "الثاني",
    "الثالث",
    "الرابع",
    "الخامس",
    "السادس",
    "السابع",
    "الثامن",
    "التاسع",
    "العاشر",
  ];

  function formatChapterOrdinal(num) {
    var n = parseInt(num, 10);
    if (n >= 1 && n <= ARABIC_ORDINALS.length) {
      return "الفصل " + ARABIC_ORDINALS[n - 1];
    }
    return "الفصل " + arDigit(n || 1);
  }

  function formatSurahCaption(surahText) {
    var raw = String(surahText || "").trim();
    if (!raw) return "";
    // Convert "يوسف: 4-5" -> "سورة يوسف · آية ٤-٥"
    var colonIdx = raw.indexOf(":");
    if (colonIdx !== -1) {
      var sName = raw.slice(0, colonIdx).trim();
      var ayahPart = raw.slice(colonIdx + 1).trim();
      var prefix = sName.indexOf("سورة") === 0 ? sName : "سورة " + sName;
      var ayahLabel = ayahPart.indexOf("-") !== -1 || ayahPart.indexOf("–") !== -1 ? "الآيات " : "آية ";
      return prefix + " · " + ayahLabel + arDigit(ayahPart);
    }
    return arDigit(raw);
  }

  function highlightInlineAyahs(paragraphText) {
    var txt = String(paragraphText || "");
    if (txt.indexOf("﴿") === -1) return txt;
    return txt.replace(/﴿([^﴾]+)﴾/g, '<span class="pr-inline-ayah">﴿$1﴾</span>');
  }

  function getProphetBookmark(slug) {
    try {
      if (window.SafeStorage) {
        var bm = window.SafeStorage.getJSON(LS_BOOKMARK_PFX + slug);
        if (bm && typeof bm === "object") return bm;
      }
      var raw = localStorage.getItem(LS_BOOKMARK_PFX + slug);
      if (raw) return JSON.parse(raw);
    } catch (e) {}
    return null;
  }

  function saveProphetBookmark(slug, data) {
    try {
      if (!data) {
        if (window.SafeStorage && typeof window.SafeStorage.remove === "function") {
          window.SafeStorage.remove(LS_BOOKMARK_PFX + slug);
        } else {
          localStorage.removeItem(LS_BOOKMARK_PFX + slug);
        }
        return;
      }
      if (window.SafeStorage) {
        window.SafeStorage.setJSON(LS_BOOKMARK_PFX + slug, data);
      } else {
        localStorage.setItem(LS_BOOKMARK_PFX + slug, JSON.stringify(data));
      }
    } catch (e) {}
  }

  function clearReaderBodyClasses() {
    document.body.classList.remove("pr-reader-active", "pr-theme-oled", "pr-theme-sepia");
  }

  function applyReaderSurfaceTheme() {
    document.body.classList.add("pr-reader-active");
    document.body.classList.toggle("pr-theme-oled", readerTheme === "oled");
    document.body.classList.toggle("pr-theme-sepia", readerTheme === "sepia");
    var chips = document.querySelectorAll(".pr-typo-theme-btn");
    chips.forEach(function (btn) {
      btn.classList.toggle("is-active", btn.getAttribute("data-theme") === readerTheme);
    });
  }

  function applyReaderTypography() {
    var article = document.querySelector(".pr-article");
    if (article) {
      article.style.fontSize = readerFontSize + "px";
      article.classList.toggle("pr-article--spacious", readerLineHeight === "spacious");
    }
    var sizeVal = document.getElementById("prFontSizeVal");
    if (sizeVal) sizeVal.textContent = arDigit(readerFontSize);
    var lineBtns = document.querySelectorAll(".pr-typo-line-btn");
    lineBtns.forEach(function (btn) {
      btn.classList.toggle("is-active", btn.getAttribute("data-line") === readerLineHeight);
    });
  }

  function closeTypoPanel() {
    if (!typoPanelOpen) return;
    typoPanelOpen = false;
    var panel = document.getElementById("prTypoPanel");
    var btn = document.getElementById("prFontBtn");
    if (panel) panel.classList.remove("pr-typo-panel--open");
    if (btn) btn.classList.remove("is-active");
  }

  function setChromeVisibility(visible) {
    isChromeHidden = !visible;
    if (!visible) closeTypoPanel();
    var topbar = document.getElementById("prTopbar");
    var pillBar = document.getElementById("prChapterPillBar");
    if (topbar) {
      topbar.classList.toggle("pr-topbar--hidden", !visible);
    }
    if (pillBar) {
      pillBar.classList.toggle("pr-pill-bar--hidden", !visible);
    }
  }

  function toggleChrome() {
    if (typoPanelOpen) {
      closeTypoPanel();
      return;
    }
    setChromeVisibility(isChromeHidden);
  }

  function handleAutoHidingScroll() {
    var currentY = window.scrollY;
    var delta = currentY - lastScrollY;

    if (Math.abs(delta) > 12) {
      if (delta > 0 && currentY > 72 && !isChromeHidden) {
        setChromeVisibility(false);
      } else if (delta < 0 && isChromeHidden) {
        setChromeVisibility(true);
      }
      lastScrollY = currentY;
    }
  }

  function formatHeaderProphetTitle(prophet) {
    if (!prophet || !prophet.name) return "قصص الأنبياء";
    var n = String(prophet.name).trim();
    if (n.indexOf("قصة") === 0) return n;
    return "قصة نبي الله " + n;
  }

  // ── Reader View ────────────────────────────────────────────
  function enterReader(container, targetChapterIdx) {
    var p = currentProphet;
    if (!p || !p.chapters || p.chapters.length === 0) return;

    var resumeChapter = 0;
    if (typeof targetChapterIdx === "number" && targetChapterIdx >= 0 && targetChapterIdx < p.chapters.length) {
      resumeChapter = targetChapterIdx;
    } else {
      var bm = getProphetBookmark(p.slug);
      var savedPos = readSavedPosition(p.slug);
      if (bm && typeof bm.chapterIdx === "number" && bm.chapterIdx < p.chapters.length) {
        resumeChapter = bm.chapterIdx;
      } else if (savedPos && typeof savedPos.chapterIdx === "number" && savedPos.chapterIdx < p.chapters.length) {
        resumeChapter = savedPos.chapterIdx;
      }
    }
    currentChapterIdx = resumeChapter;

    // Register with AppRouter for Hardware Back Button handling
    if (window.AppRouter && !window.AppRouter.isModalOpen("prophetReader")) {
      window.AppRouter.pushModal("prophetReader", function () {
        window._exitReader(false);
      });
    }

    applyReaderSurfaceTheme();
    renderReaderShell(container);
    renderChapter();

    // Show resume toast if resuming mid-story
    if (resumeChapter > 0 && p.chapters[resumeChapter]) {
      showResumeToast("متابعة القراءة: " + p.chapters[resumeChapter].title);
    }

    // Hide bottom nav for immersive reading
    var bottomNav = document.getElementById("bottomNav");
    if (bottomNav) bottomNav.style.display = "none";
  }

  function renderReaderShell(container) {
    var p = currentProphet;
    var html = '<div class="pr-reader-shell">';

    // Ultra-thin warm gold reading progress line (always visible below status bar)
    html +=
      '<div class="pr-progress-bar" id="prProgressBar" aria-hidden="true"><div class="pr-progress-fill" id="prProgressFill"></div></div>';

    // Minimal fixed luxury top bar (auto-hiding)
    html += '<header class="pr-topbar" id="prTopbar">';
    html += '  <div class="pr-topbar-inner">';
    html +=
      '    <button class="pr-top-back" onclick="window._exitReader()" title="العودة" aria-label="العودة"><i class="fas fa-arrow-right"></i></button>';
    html += '    <div class="pr-topbar-title-wrap">';
    html += '      <span class="pr-topbar-name">' + formatHeaderProphetTitle(p) + "</span>";
    html += "    </div>";
    html += '    <div class="pr-topbar-actions">';
    html +=
      '      <button class="pr-top-action-btn" id="prBookmarkBtn" onclick="window._toggleProphetBookmark()" title="حفظ علامة مرجعية" aria-label="علامة مرجعية"><i class="fas fa-bookmark"></i></button>';
    html +=
      '      <button class="pr-top-action-btn pr-top-action-btn--aa" id="prFontBtn" onclick="window._toggleTypoPanel()" title="إعدادات القراءة والخط" aria-label="حجم الخط وإعدادات القراءة"><span>Aa</span></button>';
    html += "    </div>";
    html += "  </div>";
    html += "</header>";

    // Floating Typography & Surface Popover (triggered by Aa)
    html += '<div class="pr-typo-panel" id="prTypoPanel" role="dialog" aria-label="إعدادات القراءة">';
    html += '  <div class="pr-typo-row">';
    html += '    <span class="pr-typo-label">حجم الخط</span>';
    html += '    <div class="pr-typo-stepper">';
    html += '      <button class="pr-typo-step-btn" onclick="window._adjustFont(-1)" aria-label="تصغير الخط">أ-</button>';
    html += '      <span class="pr-typo-size-val" id="prFontSizeVal">' + arDigit(readerFontSize) + "</span>";
    html += '      <button class="pr-typo-step-btn pr-typo-step-btn--lg" onclick="window._adjustFont(1)" aria-label="تكبير الخط">أ+</button>';
    html += "    </div>";
    html += "  </div>";
    html += '  <div class="pr-typo-row">';
    html += '    <span class="pr-typo-label">تباعد الأسطر</span>';
    html += '    <div class="pr-typo-seg">';
    html += '      <button class="pr-typo-line-btn' + (readerLineHeight === "comfort" ? " is-active" : "") + '" data-line="comfort" onclick="window._setReaderLineHeight(\'comfort\')">مريح</button>';
    html += '      <button class="pr-typo-line-btn' + (readerLineHeight === "spacious" ? " is-active" : "") + '" data-line="spacious" onclick="window._setReaderLineHeight(\'spacious\')">واسع</button>';
    html += "    </div>";
    html += "  </div>";
    html += '  <div class="pr-typo-row">';
    html += '    <span class="pr-typo-label">خلفية القراءة</span>';
    html += '    <div class="pr-typo-seg">';
    html += '      <button class="pr-typo-theme-btn' + (readerTheme === "default" ? " is-active" : "") + '" data-theme="default" onclick="window._setReaderTheme(\'default\')">التطبيق</button>';
    html += '      <button class="pr-typo-theme-btn' + (readerTheme === "oled" ? " is-active" : "") + '" data-theme="oled" onclick="window._setReaderTheme(\'oled\')">ليلي داكن</button>';
    html += '      <button class="pr-typo-theme-btn' + (readerTheme === "sepia" ? " is-active" : "") + '" data-theme="sepia" onclick="window._setReaderTheme(\'sepia\')">ورقي دافئ</button>';
    html += "    </div>";
    html += "  </div>";
    html += "</div>";

    // Chapter content area
    html += '<div class="pr-chapter-content" id="prChapterContent"></div>';

    // Pinned Bottom Translucent Glass Navigation Bar (3-zone luxury book bar)
    html += '<nav class="pr-chapter-pill-bar" id="prChapterPillBar" aria-label="التنقل بين الفصول">';
    html += '  <div class="pr-bottom-inner">';
    html +=
      '    <button class="pr-nav-btn-ghost" id="prPrevBtn" onclick="window._prevChapter()" title="الفصل السابق"><span>السابق</span></button>';
    html +=
      '    <button class="pr-nav-index-btn" id="prIndexBtn" onclick="window._toggleDrawer()" title="فهرس الفصول"><span id="prNavIndicator"></span></button>';
    html +=
      '    <button class="pr-nav-btn-primary" id="prNextBtn" onclick="window._handlePrimaryNav()"><span id="prNextBtnText">الفصل التالي</span></button>';
    html += "  </div>";
    html += "</nav>";

    // Chapter drawer bottom sheet
    html +=
      '<div class="pr-drawer-overlay" id="prDrawerOverlay" onclick="window._toggleDrawer()"></div>';
    html += '<div class="pr-drawer" id="prDrawer">';
    html += '  <div class="pr-sheet-handle"></div>';
    html += '  <div class="pr-drawer-header">';
    html += '    <h3>فهرس فصول القصة</h3>';
    html +=
      '    <button class="pr-drawer-close" onclick="window._toggleDrawer()" title="إغلاق" aria-label="إغلاق"><i class="fas fa-times"></i></button>';
    html += "  </div>";
    html += '  <div class="pr-drawer-progress" id="prDrawerProgress"></div>';
    html += '  <div class="pr-drawer-list" id="prDrawerList"></div>';
    html += "</div>";

    // Subtle toast
    html += '<div class="pr-resume-toast hidden" id="prResumeToast"></div>';
    html += "</div>";

    container.innerHTML = html;

    // Tap in prose area to toggle chrome / close typo popover
    var contentEl = document.getElementById("prChapterContent");
    if (contentEl) {
      contentEl.addEventListener("click", function (e) {
        if (e.target.closest("button, a, .pr-quran-verse, .pr-hadith-box, .pr-sources-section")) return;
        toggleChrome();
      });
    }

    // Populate drawer
    renderDrawer();

    // Setup scroll listener for real-time progress & auto-hiding chrome (passive + rAF)
    lastScrollY = window.scrollY;
    isChromeHidden = false;
    typoPanelOpen = false;
    if (scrollHandler) {
      window.removeEventListener("scroll", scrollHandler);
    }
    var scrollRafId = 0;
    scrollHandler = function () {
      if (scrollRafId) return;
      scrollRafId = requestAnimationFrame(function () {
        scrollRafId = 0;
        updateScrollProgress();
        handleAutoHidingScroll();
        debouncedSavePosition();
      });
    };
    window.addEventListener("scroll", scrollHandler, { passive: true });
  }

  var saveTimer = null;
  function debouncedSavePosition() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(savePosition, 1000);
  }

  function renderChapter() {
    var p = currentProphet;
    var ch = p.chapters[currentChapterIdx];
    if (!ch) return;

    var contentEl = document.getElementById("prChapterContent");
    if (!contentEl) return;

    var articleCls =
      "pr-article" + (readerLineHeight === "spacious" ? " pr-article--spacious" : "");
    var html =
      '<article class="' + articleCls + '" style="font-size:' + readerFontSize + 'px">';

    // Luxury book chapter header with delicate golden floral SVG divider
    html += '<header class="pr-chapter-head">';
    html +=
      '<div class="pr-book-ornament" aria-hidden="true">' +
      '<span class="pr-book-ornament__line"></span>' +
      '<svg class="pr-book-ornament__svg" viewBox="0 0 88 20" fill="none" xmlns="http://www.w3.org/2000/svg">' +
      '<path d="M44 2C41.5 6.5 38 9 33 10C38 11 41.5 13.5 44 18C46.5 13.5 50 11 55 10C50 9 46.5 6.5 44 2Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>' +
      '<circle cx="44" cy="10" r="1.8" fill="currentColor"/>' +
      '<path d="M29 10C25 7.2 21 6.5 17 10C21 13.5 25 12.8 29 10Z" stroke="currentColor" stroke-width="1" opacity="0.85"/>' +
      '<path d="M59 10C63 7.2 67 6.5 71 10C67 13.5 63 12.8 59 10Z" stroke="currentColor" stroke-width="1" opacity="0.85"/>' +
      '<path d="M13 10H2M75 10H86" stroke="currentColor" stroke-width="0.9" stroke-linecap="round" opacity="0.6"/>' +
      '<circle cx="15" cy="10" r="1" fill="currentColor" opacity="0.7"/>' +
      '<circle cx="73" cy="10" r="1" fill="currentColor" opacity="0.7"/>' +
      "</svg>" +
      '<span class="pr-book-ornament__line"></span>' +
      "</div>";

    html += '<h2 class="pr-chapter-title">' + ch.title + "</h2>";

    // Quiet unboxed metadata line: "الفصل الأول · ٨ دقائق للقراءة"
    var metaParts = [formatChapterOrdinal(ch.chapterId || currentChapterIdx + 1)];
    if (ch.readingTimeMinutes) {
      metaParts.push(formatProphetCount(ch.readingTimeMinutes, "minute") + " للقراءة");
    }
    html += '<div class="pr-chapter-meta">' + metaParts.join(" · ") + "</div>";

    if (currentChapterIdx === 0) {
      html += '<div class="pr-basmala">بِسْمِ اللهِ الرَّحْمَنِ الرَّحِيمِ</div>';
    }
    html += "</header>";

    // Interleave the first Quranic verse gracefully mid-prose when there are 3+ paragraphs
    // (matches the refined editorial book rhythm in the mockup)
    var quranVerses = Array.isArray(ch.quranicVerses) ? ch.quranicVerses : [];
    var embeddedVerse = null;
    var remainingVerses = quranVerses;
    if (quranVerses.length > 0 && ch.paragraphs && ch.paragraphs.length >= 2) {
      embeddedVerse = quranVerses[0];
      remainingVerses = quranVerses.slice(1);
    }
    var embedAfterIdx = ch.paragraphs ? Math.min(1, ch.paragraphs.length - 1) : -1;

    // Book prose paragraphs
    ch.paragraphs.forEach(function (para, idx) {
      html += '<p class="pr-paragraph">' + highlightInlineAyahs(para) + "</p>";
      if (embeddedVerse && idx === embedAfterIdx) {
        html += renderQuranVerseCard(embeddedVerse);
      }
    });

    // Any additional Quranic verses in this chapter
    if (remainingVerses.length > 0) {
      html += '<div class="pr-ornament-divider" aria-hidden="true"><span>✦</span></div>';
      html += '<section class="pr-quran-section">';
      html += '<h3 class="pr-section-label">من الآيات الكريمة في هذا الفصل</h3>';
      remainingVerses.forEach(function (v) {
        html += renderQuranVerseCard(v);
      });
      html += "</section>";
    }

    // Hadiths
    if (ch.hadiths && ch.hadiths.length > 0) {
      html += '<div class="pr-ornament-divider" aria-hidden="true"><span>✦</span></div>';
      html += '<section class="pr-hadith-section">';
      html += '<h3 class="pr-section-label">من السنة النبوية</h3>';
      ch.hadiths.forEach(function (h) {
        html += '<blockquote class="pr-hadith-box">';
        html += '<p class="pr-hadith-text">« ' + h.text + " »</p>";
        if (h.source) {
          html += '<cite class="pr-hadith-source">' + h.source + "</cite>";
        }
        html += "</blockquote>";
      });
      html += "</section>";
    }

    // End-of-chapter completion action (keeps the bottom bar 3-zone and uncluttered)
    html += '<div class="pr-chapter-done-wrap">';
    html +=
      '<button class="pr-chapter-done-btn" id="prCompleteBtn" onclick="window._completeChapter()">' +
      '<i class="fas fa-check-circle"></i>' +
      '<span id="prCompleteBtnText">أتممت قراءة هذا الفصل</span>' +
      "</button>";
    html += "</div>";

    // Quiet Sources footer
    if (p.sources && p.sources.length > 0) {
      html += '<footer class="pr-sources-section">';
      html += '<div class="pr-sources-title">المراجع والمصادر</div>';
      html += '<div class="pr-sources-inline">' + p.sources.join(" · ") + "</div>";
      html += "</footer>";
    }

    html += "</article>";
    contentEl.innerHTML = html;

    // Update completion state, bookmark icon & bottom bar
    renderCompleteButton();
    updateBookmarkButton();
    updateBottomNavBar();
    updateProgressBar();
    updateDrawerActive();
    updateDrawerProgress();
    savePosition();

    // Ensure chrome is visible on chapter change and scroll cleanly to top
    setChromeVisibility(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
    setTimeout(updateScrollProgress, 120);
  }

  function renderQuranVerseCard(v) {
    var html = '<blockquote class="pr-quran-verse">';
    html +=
      '<p class="pr-quran-text"><span class="pr-ayah-orn" aria-hidden="true">﴿</span> ' +
      v.text +
      ' <span class="pr-ayah-orn" aria-hidden="true">﴾</span></p>';
    if (v.surah) {
      html += '<cite class="pr-quran-cite">' + formatSurahCaption(v.surah) + "</cite>";
    }
    html += "</blockquote>";
    return html;
  }

  function updateBookmarkButton() {
    var btn = document.getElementById("prBookmarkBtn");
    if (!btn || !currentProphet) return;
    var bm = getProphetBookmark(currentProphet.slug);
    var isBookmarkedHere = bm && bm.chapterIdx === currentChapterIdx;
    btn.classList.toggle("is-bookmarked", !!isBookmarkedHere);
    btn.setAttribute("aria-pressed", isBookmarkedHere ? "true" : "false");
  }

  function updateBottomNavBar() {
    if (!currentProphet) return;
    var total = currentProphet.chapters.length;
    var isFirst = currentChapterIdx <= 0;
    var isLast = currentChapterIdx >= total - 1;

    var navInd = document.getElementById("prNavIndicator");
    if (navInd) {
      navInd.textContent =
        "الفصول " + arDigit(currentChapterIdx + 1) + "/" + arDigit(total);
    }

    var prevBtn = document.getElementById("prPrevBtn");
    if (prevBtn) {
      prevBtn.disabled = isFirst;
      prevBtn.classList.toggle("is-disabled", isFirst);
    }

    var nextBtn = document.getElementById("prNextBtn");
    var nextText = document.getElementById("prNextBtnText");
    if (nextBtn && nextText) {
      if (isLast) {
        var done = isStoryComplete(currentProphet.slug, total);
        nextText.textContent = done ? "ملخص القصة" : "إتمام القصة";
      } else {
        nextText.textContent = "الفصل التالي";
      }
    }
  }

  // ── Complete Reading Button ────────────────────────────────
  function renderCompleteButton() {
    if (!currentProphet) return;

    var slug = currentProphet.slug;
    var alreadyRead = isChapterRead(slug, currentChapterIdx);

    var btn = document.getElementById("prCompleteBtn");
    var btnText = document.getElementById("prCompleteBtnText");
    if (btn) {
      if (alreadyRead) {
        btn.classList.add("is-done");
        if (btnText) btnText.textContent = "تمّت قراءة هذا الفصل";
        btn.disabled = true;
      } else {
        btn.classList.remove("is-done");
        if (btnText) btnText.textContent = "أتممت قراءة هذا الفصل";
        btn.disabled = false;
      }
    }
  }

  // ── Complete Chapter Action ────────────────────────────────
  window._completeChapter = function () {
    if (!currentProphet) return;

    var slug = currentProphet.slug;
    var totalChapters = currentProphet.chapters.length;

    markChapterRead(slug, currentChapterIdx);
    showCompleteAnimation();
    renderCompleteButton();
    updateBottomNavBar();
    updateDrawerActive();
    updateDrawerProgress();
    updateProgressBar();

    if (isStoryComplete(slug, totalChapters)) {
      setTimeout(function () {
        showCompletionScreen();
      }, 1400);
    } else if (currentChapterIdx < totalChapters - 1) {
      setTimeout(function () {
        currentChapterIdx++;
        renderChapter();
      }, 1400);
    }
  };

  window._handlePrimaryNav = function () {
    if (!currentProphet) return;
    var total = currentProphet.chapters.length;
    if (currentChapterIdx < total - 1) {
      window._nextChapter();
    } else if (isStoryComplete(currentProphet.slug, total)) {
      showCompletionScreen();
    } else {
      window._completeChapter();
    }
  };

  // ── Complete Animation (Check + Confetti) ──────────────────
  function showCompleteAnimation() {
    var animEl = document.createElement("div");
    animEl.className = "pr-complete-anim";
    animEl.innerHTML = '<div class="pr-check-circle"><i class="fas fa-check"></i></div>';
    document.body.appendChild(animEl);

    var confettiEl = document.createElement("div");
    confettiEl.className = "pr-confetti";
    var colors = ["#34d1a8", "#12a383", "#6ee7c4", "#e6bd62", "#c99a33"];
    for (var i = 0; i < 24; i++) {
      var piece = document.createElement("div");
      piece.className = "pr-confetti-piece";
      piece.style.left = Math.random() * 100 + "%";
      piece.style.top = (Math.random() * 40 + 20) + "%";
      piece.style.backgroundColor = colors[Math.floor(Math.random() * colors.length)];
      piece.style.animationDelay = (Math.random() * 0.4) + "s";
      piece.style.animationDuration = (0.9 + Math.random() * 0.8) + "s";
      piece.style.width = (6 + Math.random() * 6) + "px";
      piece.style.height = (6 + Math.random() * 6) + "px";
      piece.style.borderRadius = Math.random() > 0.5 ? "50%" : "2px";
      confettiEl.appendChild(piece);
    }
    document.body.appendChild(confettiEl);

    setTimeout(function () {
      if (animEl.parentNode) animEl.parentNode.removeChild(animEl);
      if (confettiEl.parentNode) confettiEl.parentNode.removeChild(confettiEl);
    }, 1700);
  }

  // ── Story Completion Screen ────────────────────────────────
  function showCompletionScreen() {
    var container = document.getElementById("prophetsPageContent");
    if (!container || !currentProphet) return;

    var p = currentProphet;
    var readCount = getReadChapters(p.slug).length;
    var totalTime = 0;
    p.chapters.forEach(function (ch) {
      totalTime += ch.readingTimeMinutes || 0;
    });

    var nextProphet = null;
    if (prophetsIndex) {
      for (var i = 0; i < prophetsIndex.length; i++) {
        if (prophetsIndex[i].slug === p.slug && i < prophetsIndex.length - 1) {
          nextProphet = prophetsIndex[i + 1];
          break;
        }
      }
    }

    var html = '<div class="pr-completion-screen">';
    html += '<div class="pr-completion-icon"><i class="fas fa-award"></i></div>';
    html += '<h2 class="pr-completion-title">ما شاء الله! أتممت القصة</h2>';
    html += '<p class="pr-completion-subtitle">أتممت قراءة قصة ' + p.name + ' بنجاح. بارك الله فيك وزادك علمًا ونورًا.</p>';

    html += '<div class="pr-completion-stats">';
    html += '<div class="pr-completion-stat"><span class="pr-completion-stat-num">' + arDigit(readCount) + '</span><span class="pr-completion-stat-label">' + formatProphetUnitLabel(readCount, "chapter") + '</span></div>';
    html += '<div class="pr-completion-stat"><span class="pr-completion-stat-num">' + arDigit(totalTime) + '</span><span class="pr-completion-stat-label">' + formatProphetUnitLabel(totalTime, "minute") + ' قراءة</span></div>';
    html += '<div class="pr-completion-stat"><span class="pr-completion-stat-num">' + arDigit(p.quranMentions) + '</span><span class="pr-completion-stat-label">ذِكراً في القرآن</span></div>';
    html += '</div>';

    html += '<div class="pr-completion-dua">اللّهم اجعلنا ممّن يتّبعون هدي أنبيائك ورسلك، وارزقنا شفاعة نبيّك محمد ﷺ يوم القيامة</div>';

    html += '<div class="pr-completion-actions">';
    if (nextProphet && nextProphet.chapterCount > 0) {
      html += '<button class="pr-completion-btn pr-completion-btn--primary" onclick="window._exitReader(); setTimeout(function(){ window._openProphet(\'' + nextProphet.slug + '\'); }, 220);">';
      html += '<span>القصة التالية: ' + nextProphet.name + '</span>';
      html += '<i class="fas fa-arrow-left"></i>';
      html += '</button>';
    }
    html += '<button class="pr-completion-btn pr-completion-btn--secondary" onclick="window._exitReader()">';
    html += '<span>العودة لقائمة الأنبياء</span>';
    html += '</button>';
    html += '</div>';
    html += '</div>';

    container.innerHTML = html;
    showCompleteAnimation();
  }

  // ── Scroll Progress (Top Gold Line) ────────────────────────
  function updateScrollProgress() {
    var progressFill = document.getElementById("prProgressFill");
    if (!progressFill) return;

    var scrollTop = window.scrollY || document.documentElement.scrollTop;
    var docHeight = document.documentElement.scrollHeight - window.innerHeight;
    if (docHeight <= 0) {
      updateProgressBar();
      return;
    }

    var pct = Math.max(4, Math.min(Math.round((scrollTop / docHeight) * 100), 100));
    progressFill.style.width = pct + "%";
  }

  function renderDrawer() {
    var p = currentProphet;
    var listEl = document.getElementById("prDrawerList");
    if (!listEl || !p) return;

    var readChapters = getReadChapters(p.slug);

    var html = "";
    p.chapters.forEach(function (ch, idx) {
      var active = idx === currentChapterIdx ? " pr-drawer-item--active" : "";
      var isRead = readChapters.indexOf(idx) !== -1;
      var readCls = isRead ? " pr-drawer-item--read" : "";

      html +=
        '<button class="pr-drawer-item' +
        active +
        readCls +
        '" data-idx="' +
        idx +
        '" onclick="window._jumpToChapter(' +
        idx +
        ')">';

      if (isRead && !active) {
        html += '<span class="pr-drawer-num"><i class="fas fa-check"></i></span>';
      } else {
        html +=
          '<span class="pr-drawer-num">' +
          arDigit(ch.chapterId || idx + 1) +
          "</span>";
      }

      html += '<span class="pr-drawer-title">' + ch.title + "</span>";

      if (isRead) {
        html += '<span class="pr-drawer-check"><i class="fas fa-check-circle"></i></span>';
      } else if (ch.readingTimeMinutes) {
        html +=
          '<span class="pr-drawer-time">' + arDigit(ch.readingTimeMinutes) + " د</span>";
      }
      html += "</button>";
    });
    listEl.innerHTML = html;

    updateDrawerProgress();
  }

  function updateDrawerProgress() {
    var progressEl = document.getElementById("prDrawerProgress");
    if (!progressEl || !currentProphet) return;

    var readChapters = getReadChapters(currentProphet.slug);
    var total = currentProphet.chapters.length;
    var pct = Math.round((readChapters.length / total) * 100);

    var html = "";
    html +=
      '<div class="pr-drawer-progress-bar"><div class="pr-drawer-progress-fill" style="width:' +
      pct +
      '%"></div></div>';
    html +=
      '<div class="pr-drawer-progress-text">' +
      arDigit(readChapters.length) +
      " من " +
      formatProphetCount(total, "chapter") +
      " · " +
      arDigit(pct) +
      "٪</div>";
    progressEl.innerHTML = html;
  }

  function updateDrawerActive() {
    var items = document.querySelectorAll(".pr-drawer-item");
    var readChapters = currentProphet ? getReadChapters(currentProphet.slug) : [];

    items.forEach(function (item, idx) {
      item.classList.toggle("pr-drawer-item--active", idx === currentChapterIdx);
      item.classList.toggle("pr-drawer-item--read", readChapters.indexOf(idx) !== -1);
    });
  }

  function updateProgressBar() {
    var fill = document.getElementById("prProgressFill");
    if (!fill || !currentProphet) return;
    var pct = Math.round(((currentChapterIdx + 1) / currentProphet.chapters.length) * 100);
    if (window.scrollY < 40) {
      fill.style.width = pct + "%";
    }
  }

  // ── Navigation ─────────────────────────────────────────────
  window._nextChapter = function () {
    if (
      !currentProphet ||
      currentChapterIdx >= currentProphet.chapters.length - 1
    )
      return;
    currentChapterIdx++;
    renderChapter();
  };

  window._prevChapter = function () {
    if (!currentProphet || currentChapterIdx <= 0) return;
    currentChapterIdx--;
    renderChapter();
  };

  window._jumpToChapter = function (idx) {
    if (!currentProphet || idx < 0 || idx >= currentProphet.chapters.length)
      return;
    currentChapterIdx = idx;
    renderChapter();
    window._toggleDrawer();
  };

  // ── Drawer & Popover Controls ──────────────────────────────
  window._toggleDrawer = function () {
    closeTypoPanel();
    chapterDrawerOpen = !chapterDrawerOpen;
    var drawer = document.getElementById("prDrawer");
    var overlay = document.getElementById("prDrawerOverlay");
    if (drawer) drawer.classList.toggle("pr-drawer--open", chapterDrawerOpen);
    if (overlay)
      overlay.classList.toggle("pr-drawer-overlay--visible", chapterDrawerOpen);

    if (chapterDrawerOpen) {
      renderDrawer();
    }
  };

  window._toggleTypoPanel = function () {
    typoPanelOpen = !typoPanelOpen;
    var panel = document.getElementById("prTypoPanel");
    var btn = document.getElementById("prFontBtn");
    if (panel) panel.classList.toggle("pr-typo-panel--open", typoPanelOpen);
    if (btn) btn.classList.toggle("is-active", typoPanelOpen);
  };

  window._toggleProphetBookmark = function () {
    if (!currentProphet) return;
    var slug = currentProphet.slug;
    var existing = getProphetBookmark(slug);
    if (existing && existing.chapterIdx === currentChapterIdx) {
      saveProphetBookmark(slug, null);
      updateBookmarkButton();
      showResumeToast("تمت إزالة العلامة المرجعية");
    } else {
      saveProphetBookmark(slug, {
        chapterIdx: currentChapterIdx,
        scrollY: window.scrollY || 0,
        timestamp: Date.now(),
      });
      updateBookmarkButton();
      showResumeToast("تم حفظ العلامة المرجعية في هذا الفصل");
    }
  };

  // ── Reader Controls ────────────────────────────────────────
  window._adjustFont = function (delta) {
    readerFontSize = Math.max(15, Math.min(30, readerFontSize + delta));
    try {
      if (window.SafeStorage) window.SafeStorage.set(LS_FONT, String(readerFontSize));
      else localStorage.setItem(LS_FONT, String(readerFontSize));
    } catch (e) {}
    applyReaderTypography();
  };

  window._setReaderLineHeight = function (mode) {
    readerLineHeight = mode === "spacious" ? "spacious" : "comfort";
    try {
      if (window.SafeStorage) window.SafeStorage.set(LS_LINE, readerLineHeight);
      else localStorage.setItem(LS_LINE, readerLineHeight);
    } catch (e) {}
    applyReaderTypography();
  };

  window._setReaderTheme = function (theme) {
    if (theme !== "default" && theme !== "oled" && theme !== "sepia") theme = "default";
    readerTheme = theme;
    try {
      if (window.SafeStorage) window.SafeStorage.set(LS_THEME, readerTheme);
      else localStorage.setItem(LS_THEME, readerTheme);
    } catch (e) {}
    applyReaderSurfaceTheme();
  };

  // ── Exit Reader ────────────────────────────────────────────
  window._exitReader = function (syncRouter) {
    if (syncRouter !== false && window.AppRouter && window.AppRouter.isModalOpen("prophetReader")) {
      window.AppRouter.closeModal("prophetReader");
      return;
    }

    currentProphet = null;
    currentChapterIdx = 0;
    chapterDrawerOpen = false;
    typoPanelOpen = false;
    clearReaderBodyClasses();

    // Restore bottom nav
    var bottomNav = document.getElementById("bottomNav");
    if (bottomNav) bottomNav.style.display = "";

    // Remove scroll listener
    if (scrollHandler) {
      window.removeEventListener("scroll", scrollHandler);
      scrollHandler = null;
    }

    initProphetsTab();

    if (typeof window.updateContinueReadingPill === "function") {
      window.updateContinueReadingPill();
    }
  };

  // ── Persistence ────────────────────────────────────────────
  function savePosition() {
    if (!currentProphet) return;
    var data = {
      chapterIdx: currentChapterIdx,
      scrollY: window.scrollY,
      timestamp: Date.now(),
    };
    if (window.SafeStorage) {
      window.SafeStorage.setJSON(LS_POS_PFX + currentProphet.slug, data);
    } else {
      try {
        localStorage.setItem(LS_POS_PFX + currentProphet.slug, JSON.stringify(data));
      } catch (e) {}
    }

    // Save to global last reading for Home shortcut
    try {
      var ch = currentProphet.chapters[currentChapterIdx];
      var totalChapters = currentProphet.chapters.length;
      var pct = Math.round(((currentChapterIdx + 1) / totalChapters) * 100);
      var lastReadData = {
        type: "prophet",
        slug: currentProphet.slug,
        name: currentProphet.name,
        title: "قصة " + currentProphet.name,
        chapterIdx: currentChapterIdx,
        chapterTitle: ch ? ch.title : ("الفصل " + (currentChapterIdx + 1)),
        totalChapters: totalChapters,
        percent: pct,
        timestamp: Date.now()
      };
      if (window.SafeStorage) {
        window.SafeStorage.setJSON("tazkeer_last_reading", lastReadData);
      } else {
        localStorage.setItem("tazkeer_last_reading", JSON.stringify(lastReadData));
      }
      if (typeof window.updateContinueReadingPill === "function") {
        window.updateContinueReadingPill();
      }
    } catch (e) {}
  }

  var toastTimer = null;
  function showResumeToast(message) {
    var toast = document.getElementById("prResumeToast");
    if (!toast) return;
    toast.innerHTML = '<i class="fas fa-bookmark"></i> <span>' + message + "</span>";
    toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.classList.add("hidden");
    }, 3000);
  }

  // ── Utilities ──────────────────────────────────────────────
  function convertToArabicNum(num) {
    if (window.TazkeerUtils && typeof window.TazkeerUtils.toArabicDigits === "function") {
      return window.TazkeerUtils.toArabicDigits(num);
    }
    var arabicDigits = ["٠", "١", "٢", "٣", "٤", "٥", "٦", "٧", "٨", "٩"];
    return String(num).replace(/[0-9]/g, function (d) {
      return arabicDigits[parseInt(d, 10)];
    });
  }
})();
