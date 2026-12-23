/**
 * ============================================================================
 * Tazkeer — Interactive Quran Hifz (Memorization), Testing & Local Recorder
 * ============================================================================
 * - Renders verified Tanzil Uthmani Quran text (Version 1.1) using `Amiri Quran`.
 * - Tap verse to highlight, auto-scroll, and play exact verse via centralized
 *   `TazkeerQuranAudio` engine.
 * - Long-press or action icon opens the full 9-action Verse Sheet (play, repeat,
 *   start Hifz here, favorite, hide, Tafsir, copy, range start/end) + manual
 *   status rating + strictly-local personal voice recording (IndexedDB only).
 * - Implements all 5 hidden-verse testing modes (A: selected verse, B: passage
 *   range, C: first word hint, D: verse number only, E: sequential exam).
 * - Independent state (`tazkeer_quran_hifz_v1`); never mutates Khatmah state.
 */
(function (global) {
  "use strict";

  var HIFZ_STATE_KEY = "tazkeer_quran_hifz_v1";

  var TEST_MODES = [
    { id: "none", label: "عرض كامل", icon: "fa-eye" },
    { id: "single", label: "إخفاء مختار", icon: "fa-eye-slash" },
    { id: "range", label: "إخفاء المقطع", icon: "fa-layer-group" },
    { id: "first_word", label: "أول كلمة", icon: "fa-font" },
    { id: "number_only", label: "رقم الآية فقط", icon: "fa-hashtag" },
    { id: "sequential", label: "اختبار متتابع", icon: "fa-graduation-cap" }
  ];

  function loadHifzPrefs() {
    var fallback = {
      currentSurah: 1,
      rangeStart: 1,
      rangeEnd: 7,
      fontSize: 21,
      testMode: "none",
      viewScope: "page", // "page" | "range" | "surah"
      layoutMode: "mushaf", // "mushaf" | "cards"
      controlsOpen: false,
      lastPageBySurah: {},
      hiddenVerses: [] // array of verse keys hidden in Mode A
    };
    try {
      var parsed = global.SafeStorage
        ? global.SafeStorage.getJSON(HIFZ_STATE_KEY)
        : (typeof localStorage !== "undefined" ? JSON.parse(localStorage.getItem(HIFZ_STATE_KEY) || "null") : null);
      if (parsed && typeof parsed === "object") {
        return Object.assign({}, fallback, parsed);
      }
    } catch (_) {}
    return fallback;
  }

  function saveHifzPrefs() {
    try {
      var payload = {
        currentSurah: _state.currentSurah,
        rangeStart: _state.rangeStart,
        rangeEnd: _state.rangeEnd,
        fontSize: _state.fontSize,
        testMode: _state.testMode,
        viewScope: _state.viewScope,
        layoutMode: _state.layoutMode,
        controlsOpen: _state.controlsOpen,
        lastPageBySurah: _state.lastPageBySurah,
        hiddenVerses: Array.from(_state.hiddenVerses)
      };
      if (global.SafeStorage) global.SafeStorage.setJSON(HIFZ_STATE_KEY, payload);
      else if (typeof localStorage !== "undefined") localStorage.setItem(HIFZ_STATE_KEY, JSON.stringify(payload));
    } catch (_) {}
  }

  var initial = loadHifzPrefs();

  var _state = {
    currentSurah: initial.currentSurah || 1,
    rangeStart: initial.rangeStart || 1,
    rangeEnd: initial.rangeEnd || 7,
    fontSize: Math.min(34, Math.max(17, Number(initial.fontSize) || 21)),
    testMode: initial.testMode || "none",
    viewScope: (initial.viewScope === "range" || initial.viewScope === "surah") ? initial.viewScope : "page",
    layoutMode: initial.layoutMode === "cards" ? "cards" : "mushaf",
    controlsOpen: Boolean(initial.controlsOpen),
    lastPageBySurah: (initial.lastPageBySurah && typeof initial.lastPageBySurah === "object") ? initial.lastPageBySurah : {},
    currentPage: null,
    hiddenVerses: new Set(Array.isArray(initial.hiddenVerses) ? initial.hiddenVerses : []),
    temporarilyRevealed: new Set(),
    activeVerseKey: null,
    selectedSheetVerseKey: null,
    tafsirLoading: false,
    tafsirResult: null,

    // Sequential test state (Mode E)
    seqIndex: 0,
    seqRevealed: false,
    seqSummary: null,

    // Local personal voice recording state (strictly local IndexedDB)
    recordedKeys: new Set(),
    isRecording: false,
    recordingVerseKey: null,
    recordingStartedAt: 0,
    playingRecordingKey: null
  };

  var _mediaRecorder = null;
  var _mediaStream = null;
  var _recordedChunks = [];
  var _recordingAudioEl = null;
  var _recordingBlobUrl = null;
  var _audioUnsub = null;
  var _longPressTimer = null;
  var _longPressTriggered = false;

  function toArabic(num) {
    return global.TazkeerQuranData ? global.TazkeerQuranData.toArabicDigits(num) : String(num);
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // ── Pure Visibility Helper (Unit-Testable) ────────────────────────────────

  /**
   * Determine how a verse should be rendered in the active Hifz test mode.
   * Returns: "full" | "hidden" | "first_word" | "number_only"
   */
  function getVerseDisplayMask(verseKey, ayahNum, opts) {
    var mode = opts.testMode || "none";
    var revealed = opts.temporarilyRevealed;
    if (revealed && revealed.has && revealed.has(verseKey)) return "full";

    if (mode === "none") return "full";
    if (mode === "single") {
      return opts.hiddenVerses && opts.hiddenVerses.has && opts.hiddenVerses.has(verseKey) ? "hidden" : "full";
    }
    if (mode === "range") {
      return (ayahNum >= opts.rangeStart && ayahNum <= opts.rangeEnd) ? "hidden" : "full";
    }
    if (mode === "first_word") {
      return (ayahNum >= opts.rangeStart && ayahNum <= opts.rangeEnd) ? "first_word" : "full";
    }
    if (mode === "number_only") {
      return (ayahNum >= opts.rangeStart && ayahNum <= opts.rangeEnd) ? "number_only" : "full";
    }
    return "full";
  }

  // ── Pure Pagination & Scope Helpers (Unit-Testable) ───────────────────────

  function getSurahPages(surah) {
    if (!surah || !Array.isArray(surah.verses)) return [];
    var pages = [];
    var pageIndex = {};
    for (var i = 0; i < surah.verses.length; i++) {
      var v = surah.verses[i];
      if (!pageIndex[v.page]) {
        var entry = {
          page: v.page,
          juz: v.juz,
          firstAyah: v.ayah,
          lastAyah: v.ayah,
          count: 1
        };
        pageIndex[v.page] = entry;
        pages.push(entry);
      } else {
        pageIndex[v.page].lastAyah = v.ayah;
        pageIndex[v.page].count++;
      }
    }
    return pages;
  }

  function resolveEffectivePage(surah, requestedPage) {
    var pages = getSurahPages(surah);
    if (!pages.length) return 1;
    for (var i = 0; i < pages.length; i++) {
      if (pages[i].page === requestedPage) return requestedPage;
    }
    return pages[0].page;
  }

  function getVisibleVersesForScope(surah, opts) {
    if (!surah || !Array.isArray(surah.verses)) return [];
    var scope = (opts && opts.viewScope) || "page";
    if (scope === "surah") return surah.verses;
    if (scope === "range") {
      var s = Math.max(1, Number(opts.rangeStart) || 1);
      var e = Math.min(surah.ayahCount, Number(opts.rangeEnd) || surah.ayahCount);
      return surah.verses.filter(function (v) { return v.ayah >= s && v.ayah <= e; });
    }
    // Default: "page" (Mushaf page-by-page — eliminates long scrolling!)
    var activePage = resolveEffectivePage(surah, opts && opts.currentPage);
    return surah.verses.filter(function (v) { return v.page === activePage; });
  }

  // ── Audio Sync Subscription ───────────────────────────────────────────────

  function ensureAudioSync() {
    if (_audioUnsub || !global.TazkeerQuranAudio) return;
    _audioUnsub = global.TazkeerQuranAudio.subscribe(function (snap) {
      var prevKey = _state.activeVerseKey;
      var nextKey = snap.status !== "idle" ? snap.currentKey : null;
      _state.activeVerseKey = nextKey;

      var host = document.getElementById("qhHifzReaderHost");
      if (!host || host.offsetParent === null) return;

      // Auto-flip Mushaf page when audio moves to a verse on another page in the active surah
      if (
        nextKey &&
        _state.viewScope === "page" &&
        snap.currentSurah === _state.currentSurah &&
        global.TazkeerQuranData &&
        global.TazkeerQuranData.isLoaded()
      ) {
        var playingVerse = global.TazkeerQuranData.getVerse(snap.currentSurah, snap.currentAyah);
        if (playingVerse && playingVerse.page !== _state.currentPage) {
          _state.currentPage = playingVerse.page;
          _state.lastPageBySurah[_state.currentSurah] = playingVerse.page;
          saveHifzPrefs();
          rerenderHost();
        }
      }

      if (prevKey !== nextKey) {
        var oldEl = prevKey ? host.querySelector('[data-key="' + prevKey + '"]') : null;
        if (oldEl) oldEl.classList.remove("is-active-verse");
        var newEl = nextKey ? host.querySelector('[data-key="' + nextKey + '"]') : null;
        if (newEl) {
          newEl.classList.add("is-active-verse");
          try {
            newEl.scrollIntoView({ behavior: "smooth", block: "center" });
          } catch (_) {}
        }
      }

      // Refresh Listen-Repeat banner inside Hifz view if active
      var lrBanner = document.getElementById("qhHifzListenRepeatBanner");
      if (lrBanner) {
        if (snap.status === "waiting_repeat") {
          lrBanner.classList.remove("hidden");
          lrBanner.innerHTML =
            '<div><i class="fas fa-microphone-lines"></i> <strong>اسمع وكرر الآن</strong> — ' +
            (snap.listenRepeatMode === "timer"
              ? "متبقي " + toArabic(snap.listenRepeatRemainingSec) + " ثانية"
              : "اضغط للمتابعة بعد الترديد") +
            '</div>' +
            '<div style="display:flex;gap:6px">' +
              '<button class="qh-btn qh-btn--primary qh-btn--sm" onclick="TazkeerQuranAudio.continueListenRepeat()">الآية التالية</button>' +
              '<button class="qh-btn qh-btn--sm" onclick="TazkeerQuranAudio.stop()">إيقاف</button>' +
            "</div>";
        } else {
          lrBanner.classList.add("hidden");
        }
      }
    });
  }

  // ── Navigation & Controls ─────────────────────────────────────────────────

  async function refreshRecordedKeys() {
    if (!global.TazkeerQuranData) return;
    var keys = await global.TazkeerQuranData.listVoiceRecordingKeys();
    _state.recordedKeys = new Set(Array.isArray(keys) ? keys : []);
  }

  async function openSurah(surahNumber, opts) {
    var data = global.TazkeerQuranData;
    if (!data) return;
    await data.ensureLoaded();
    await refreshRecordedKeys();

    var sNum = data.isValidSurahNumber(surahNumber) ? Number(surahNumber) : 1;
    var maxAyah = data.getAyahCountForSurah(sNum);
    var options = opts || {};

    _state.currentSurah = sNum;
    _state.rangeStart = options.rangeStart ? Math.max(1, Math.min(maxAyah, Number(options.rangeStart))) : 1;
    _state.rangeEnd = options.rangeEnd ? Math.max(_state.rangeStart, Math.min(maxAyah, Number(options.rangeEnd))) : Math.min(maxAyah, 10);
    if (options.testMode) _state.testMode = options.testMode;

    var targetAyah = options.focusAyah || _state.rangeStart || 1;
    var targetVerse = data.getVerse(sNum, targetAyah);
    if (targetVerse) {
      _state.currentPage = targetVerse.page;
      _state.lastPageBySurah[sNum] = targetVerse.page;
    }

    _state.temporarilyRevealed.clear();
    _state.seqIndex = 0;
    _state.seqRevealed = false;
    _state.seqSummary = null;
    saveHifzPrefs();

    // Ensure Quran tab is in Hifz mode
    if (typeof global.switchQuranWorkspaceMode === "function") {
      global.switchQuranWorkspaceMode("hifz", { skipRender: false });
    } else {
      var host = document.getElementById("qhHifzReaderHost");
      if (host) renderHifzView(host);
    }

    if (options.focusAyah) {
      setTimeout(function () {
        var el = document.querySelector('[data-key="' + sNum + ":" + options.focusAyah + '"]');
        if (el) {
          try { el.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (_) {}
          el.classList.add("is-flash-focus");
          setTimeout(function () { el.classList.remove("is-flash-focus"); }, 1600);
        }
      }, 120);
    }
  }

  function changeSurah(surahNumber) {
    var data = global.TazkeerQuranData;
    if (!data) return;
    var sNum = data.isValidSurahNumber(surahNumber) ? Number(surahNumber) : 1;
    var surah = data.getSurah(sNum);
    var maxAyah = data.getAyahCountForSurah(sNum);
    _state.currentSurah = sNum;

    var savedPage = _state.lastPageBySurah[sNum] || (surah ? surah.startPage : 1);
    _state.currentPage = surah ? resolveEffectivePage(surah, savedPage) : 1;

    // Default passage range to the verses on the active page for effortless memorization
    var pageVerses = surah ? surah.verses.filter(function (v) { return v.page === _state.currentPage; }) : [];
    if (pageVerses.length) {
      _state.rangeStart = pageVerses[0].ayah;
      _state.rangeEnd = pageVerses[pageVerses.length - 1].ayah;
    } else {
      _state.rangeStart = 1;
      _state.rangeEnd = Math.min(maxAyah, 10);
    }

    _state.temporarilyRevealed.clear();
    _state.seqIndex = 0;
    _state.seqRevealed = false;
    _state.seqSummary = null;
    saveHifzPrefs();
    rerenderHost();
  }

  function setViewScope(scope) {
    _state.viewScope = (scope === "range" || scope === "surah") ? scope : "page";
    saveHifzPrefs();
    rerenderHost();
  }

  function setLayoutMode(layout) {
    _state.layoutMode = layout === "cards" ? "cards" : "mushaf";
    saveHifzPrefs();
    rerenderHost();
  }

  function goToSurahPage(pageNumber) {
    var data = global.TazkeerQuranData;
    if (!data || !data.isLoaded()) return;
    var surah = data.getSurah(_state.currentSurah);
    if (!surah) return;
    var resolved = resolveEffectivePage(surah, Number(pageNumber));
    _state.currentPage = resolved;
    _state.lastPageBySurah[surah.number] = resolved;
    _state.viewScope = "page";

    // Sync passage bounds to current page so "تشغيل المقطع" and test modes match the visible page
    var pageVerses = surah.verses.filter(function (v) { return v.page === resolved; });
    if (pageVerses.length) {
      _state.rangeStart = pageVerses[0].ayah;
      _state.rangeEnd = pageVerses[pageVerses.length - 1].ayah;
    }
    _state.temporarilyRevealed.clear();
    saveHifzPrefs();
    rerenderHost();

    var host = document.getElementById("qhHifzReaderHost");
    if (host) {
      try { host.scrollIntoView({ behavior: "smooth", block: "start" }); } catch (_) {}
    }
  }

  function stepSurahPage(delta) {
    var data = global.TazkeerQuranData;
    if (!data || !data.isLoaded()) return;
    var surah = data.getSurah(_state.currentSurah);
    if (!surah) return;
    var pages = getSurahPages(surah);
    var cur = resolveEffectivePage(surah, _state.currentPage);
    var idx = -1;
    for (var i = 0; i < pages.length; i++) {
      if (pages[i].page === cur) { idx = i; break; }
    }
    var nextIdx = idx + delta;
    if (nextIdx >= 0 && nextIdx < pages.length) {
      goToSurahPage(pages[nextIdx].page);
    }
  }

  function jumpToAyah(ayahNumber) {
    var data = global.TazkeerQuranData;
    if (!data || !data.isLoaded()) return;
    var maxAyah = data.getAyahCountForSurah(_state.currentSurah);
    var aNum = Math.max(1, Math.min(maxAyah, Number(ayahNumber) || 1));
    var verse = data.getVerse(_state.currentSurah, aNum);
    if (!verse) return;

    if (_state.viewScope === "page") {
      _state.currentPage = verse.page;
      _state.lastPageBySurah[_state.currentSurah] = verse.page;
    } else if (_state.viewScope === "range" && (aNum < _state.rangeStart || aNum > _state.rangeEnd)) {
      _state.viewScope = "page";
      _state.currentPage = verse.page;
      _state.lastPageBySurah[_state.currentSurah] = verse.page;
    }
    saveHifzPrefs();
    rerenderHost();

    setTimeout(function () {
      var el = document.querySelector('[data-key="' + verse.key + '"]');
      if (el) {
        try { el.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (_) {}
        el.classList.add("is-flash-focus");
        setTimeout(function () { el.classList.remove("is-flash-focus"); }, 1600);
      }
    }, 80);
  }

  function playCurrentPage() {
    var data = global.TazkeerQuranData;
    var audio = global.TazkeerQuranAudio;
    if (!data || !audio || !data.isLoaded()) return;
    var surah = data.getSurah(_state.currentSurah);
    if (!surah) return;
    var activePage = resolveEffectivePage(surah, _state.currentPage);
    var pageVerses = surah.verses.filter(function (v) { return v.page === activePage; });
    if (!pageVerses.length) return;
    audio.playRange(surah.number, pageVerses[0].ayah, pageVerses[pageVerses.length - 1].ayah);
  }

  function adjustFontSize(delta) {
    _state.fontSize = Math.min(34, Math.max(18, _state.fontSize + delta));
    saveHifzPrefs();
    rerenderHost();
  }

  function toggleControlsPanel() {
    _state.controlsOpen = !_state.controlsOpen;
    saveHifzPrefs();
    rerenderHost();
  }

  function setTestMode(modeId) {
    _state.testMode = modeId;
    _state.temporarilyRevealed.clear();
    _state.seqIndex = 0;
    _state.seqRevealed = false;
    _state.seqSummary = null;
    saveHifzPrefs();
    rerenderHost();
  }

  function setRangeBounds(startAyah, endAyah) {
    var data = global.TazkeerQuranData;
    if (!data) return false;
    var maxAyah = data.getAyahCountForSurah(_state.currentSurah);
    var s = Math.max(1, Math.min(maxAyah, Number(startAyah) || 1));
    var e = Math.max(1, Math.min(maxAyah, Number(endAyah) || maxAyah));
    if (s > e) {
      if (typeof global.showNotification === "function") {
        global.showNotification("آية البداية يجب أن تكون قبل أو تساوي آية النهاية.", "error");
      }
      return false;
    }
    _state.rangeStart = s;
    _state.rangeEnd = e;
    _state.seqIndex = 0;
    _state.seqRevealed = false;
    saveHifzPrefs();
    rerenderHost();
    return true;
  }

  function playSelectedPassage() {
    if (!global.TazkeerQuranAudio) return;
    global.TazkeerQuranAudio.playRange(_state.currentSurah, _state.rangeStart, _state.rangeEnd);
  }

  function revealAllTemporary() {
    var data = global.TazkeerQuranData;
    if (!data) return;
    var verses = data.getVersesBySurah(_state.currentSurah);
    for (var i = 0; i < verses.length; i++) {
      _state.temporarilyRevealed.add(verses[i].key);
    }
    rerenderHost();
  }

  function hideAllAgain() {
    _state.temporarilyRevealed.clear();
    rerenderHost();
  }

  // ── Verse Tap & Long Press ────────────────────────────────────────────────

  function handleVerseTap(surah, ayah) {
    if (_longPressTriggered) {
      _longPressTriggered = false;
      return;
    }
    var key = surah + ":" + ayah;
    var mask = getVerseDisplayMask(key, ayah, _state);

    if (mask !== "full") {
      // Tap reveals hidden verse during test mode
      _state.temporarilyRevealed.add(key);
      rerenderHost();
      return;
    }

    // Normal tap plays exact verse and highlights it
    if (global.TazkeerQuranAudio) {
      global.TazkeerQuranAudio.playVerse(surah, ayah, { scope: "verse" });
    }
  }

  function onVersePointerDown(surah, ayah) {
    clearTimeout(_longPressTimer);
    _longPressTriggered = false;
    _longPressTimer = setTimeout(function () {
      _longPressTriggered = true;
      openVerseActionSheet(surah, ayah);
    }, 520);
  }

  function onVersePointerUp() {
    clearTimeout(_longPressTimer);
  }

  // ── Verse Action Bottom Sheet (All 9 Required Actions + Status + Recorder) ─

  function ensureVerseSheetDom() {
    if (typeof document === "undefined" || !document.body) return;
    if (document.getElementById("qhVerseActionSheet")) return;
    var sheet = document.createElement("div");
    sheet.id = "qhVerseActionSheet";
    sheet.className = "pt-sheet qh-verse-sheet";
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    sheet.setAttribute("aria-label", "خيارات الآية");
    sheet.innerHTML =
      '<div class="pt-sheet__backdrop" onclick="TazkeerQuranHifz.closeVerseActionSheet()"></div>' +
      '<div class="pt-sheet__panel qh-verse-sheet__panel">' +
        '<div class="pt-sheet__handle"></div>' +
        '<div id="qhVerseActionSheetBody"></div>' +
      "</div>";
    document.body.appendChild(sheet);
  }

  async function openVerseActionSheet(surah, ayah) {
    ensureVerseSheetDom();
    var key = surah + ":" + ayah;
    _state.selectedSheetVerseKey = key;
    _state.tafsirResult = null;
    _state.tafsirLoading = false;
    await refreshRecordedKeys();

    var sheet = document.getElementById("qhVerseActionSheet");
    if (sheet) sheet.classList.add("is-open");
    document.body.classList.add("modal-open");
    renderVerseActionSheetBody();

    if (global.AppRouter && !global.AppRouter.isModalOpen("qhVerseActionSheet")) {
      global.AppRouter.pushModal("qhVerseActionSheet", function () {
        closeVerseActionSheet(false);
      });
    }
  }

  function closeVerseActionSheet(syncRouter) {
    stopRecordingPlayback();
    var sheet = document.getElementById("qhVerseActionSheet");
    if (sheet) sheet.classList.remove("is-open");
    if (document.body && (!global.AppRouter || !global.AppRouter.isModalOpen())) {
      document.body.classList.remove("modal-open");
    }
    if (syncRouter !== false && global.AppRouter && global.AppRouter.isModalOpen("qhVerseActionSheet")) {
      global.AppRouter.closeModal("qhVerseActionSheet");
    }
  }

  function renderVerseActionSheetBody() {
    var body = document.getElementById("qhVerseActionSheetBody");
    if (!body || !_state.selectedSheetVerseKey) return;
    var data = global.TazkeerQuranData;
    var planner = global.TazkeerQuranPlanner;
    var verse = data ? data.getVerseByKey(_state.selectedSheetVerseKey) : null;
    if (!verse) return;

    var rec = planner ? planner.getVerseRecord(verse.key) : { status: "NEW", favorite: false, note: "" };
    var isHidden = _state.hiddenVerses.has(verse.key);
    var hasRec = _state.recordedKeys.has(verse.key);
    var isRecordingThis = _state.isRecording && _state.recordingVerseKey === verse.key;
    var isPlayingRec = _state.playingRecordingKey === verse.key;

    body.innerHTML =
      '<div class="qh-fp-head">' +
        '<div>' +
          '<div class="qh-fp-title">سورة ' + verse.surahName + " — الآية " + toArabic(verse.ayah) + "</div>" +
          '<div class="qh-fp-sub">صفحة ' + toArabic(verse.page) + " • الجزء " + toArabic(verse.juz) + "</div>" +
        "</div>" +
        '<button class="pt-ksheet-close" onclick="TazkeerQuranHifz.closeVerseActionSheet()" aria-label="إغلاق"><i class="fas fa-xmark"></i></button>' +
      "</div>" +

      '<div class="qh-fp-verse-preview">' + verse.text + ' <span class="qh-ayah-end">﴿' + toArabic(verse.ayah) + '﴾</span></div>' +

      // 9 Required Actions Grid
      '<div class="qh-action-grid">' +
        '<button class="qh-action-btn" onclick="TazkeerQuranHifz.sheetAction(\'play\')"><i class="fas fa-play"></i><span>تشغيل الآية</span></button>' +
        '<button class="qh-action-btn" onclick="TazkeerQuranHifz.sheetAction(\'repeat\')"><i class="fas fa-repeat"></i><span>تكرار الآية (٣×)</span></button>' +
        '<button class="qh-action-btn" onclick="TazkeerQuranHifz.sheetAction(\'start_hifz\')"><i class="fas fa-book-open-reader"></i><span>بدء الحفظ من هنا</span></button>' +
        '<button class="qh-action-btn' + (rec.favorite ? " is-active" : "") + '" onclick="TazkeerQuranHifz.sheetAction(\'favorite\')"><i class="fas fa-star"></i><span>' + (rec.favorite ? "في المفضلة" : "إضافة للمفضلة") + "</span></button>" +
        '<button class="qh-action-btn' + (isHidden ? " is-active" : "") + '" onclick="TazkeerQuranHifz.sheetAction(\'toggle_hide\')"><i class="fas ' + (isHidden ? "fa-eye" : "fa-eye-slash") + '"></i><span>' + (isHidden ? "إظهار الآية" : "إخفاء الآية") + "</span></button>" +
        '<button class="qh-action-btn" onclick="TazkeerQuranHifz.sheetAction(\'tafsir\')"><i class="fas fa-book-open"></i><span>إظهار التفسير</span></button>' +
        '<button class="qh-action-btn" onclick="TazkeerQuranHifz.sheetAction(\'copy\')"><i class="fas fa-copy"></i><span>نسخ الآية</span></button>' +
        '<button class="qh-action-btn" onclick="TazkeerQuranHifz.sheetAction(\'range_start\')"><i class="fas fa-bracket-square"></i><span>بداية المقطع</span></button>' +
        '<button class="qh-action-btn" onclick="TazkeerQuranHifz.sheetAction(\'range_end\')"><i class="fas fa-bracket-square-right"></i><span>نهاية المقطع</span></button>' +
      "</div>" +

      // Tafsir panel (when requested)
      (_state.tafsirLoading
        ? '<div class="qh-tafsir-box"><i class="fas fa-spinner fa-spin"></i> جارٍ تحميل التفسير الميسّر...</div>'
        : _state.tafsirResult
          ? '<div class="qh-tafsir-box">' +
              (_state.tafsirResult.ok
                ? '<div class="qh-tafsir-text">' + escapeHtml(_state.tafsirResult.text) + '</div><div class="qh-tafsir-src">' + escapeHtml(_state.tafsirResult.source) + "</div>"
                : '<div class="qh-muted">' + escapeHtml(_state.tafsirResult.error) + "</div>") +
            "</div>"
          : "") +

      // Manual Memorization Status Rating (never auto-marked!)
      '<div class="qh-sheet-block">' +
        '<div class="qh-fp-label">تقييم حالة الحفظ (تحديث يدوي)</div>' +
        '<div class="qh-status-pills">' +
          [
            { id: "NEW", label: "لم أحفظها بعد" },
            { id: "NEEDS_REVISION", label: "أحتاج مراجعة" },
            { id: "IN_PROGRESS", label: "محفوظة جزئيًا" },
            { id: "MEMORIZED", label: "محفوظة" },
            { id: "MASTERED", label: "محفوظة بإتقان" }
          ].map(function (st) {
            return '<button class="qh-chip' + (rec.status === st.id ? " is-active" : "") + '" onclick="TazkeerQuranHifz.rateVerseStatus(\'' + verse.key + '\',\'' + st.id + '\')">' + st.label + "</button>";
          }).join("") +
        "</div>" +
      "</div>" +

      // Optional Local Personal Voice Recording (Strictly Local, No Fake AI Claims)
      '<div class="qh-sheet-block qh-recorder-box">' +
        '<div class="qh-fp-label"><i class="fas fa-microphone"></i> تسجيل صوتي شخصي للمراجعة الذاتية</div>' +
        '<div class="qh-recorder-actions">' +
          (isRecordingThis
            ? '<button class="qh-btn qh-btn--danger" onclick="TazkeerQuranHifz.stopVoiceRecording()"><i class="fas fa-stop"></i> إيقاف التسجيل وحفظه</button>'
            : '<button class="qh-btn qh-btn--primary" onclick="TazkeerQuranHifz.startVoiceRecording(\'' + verse.key + '\')"><i class="fas fa-microphone"></i> ' + (hasRec ? "إعادة التسجيل" : "تسجيل تلاوتي") + "</button>") +
          (hasRec && !isRecordingThis
            ? '<button class="qh-btn" onclick="TazkeerQuranHifz.togglePlayVoiceRecording(\'' + verse.key + '\')"><i class="fas ' + (isPlayingRec ? "fa-stop" : "fa-play") + '"></i> ' + (isPlayingRec ? "إيقاف" : "استماع لتسجيلي") + "</button>" +
              '<button class="qh-btn qh-btn--danger qh-btn--sm" onclick="TazkeerQuranHifz.deleteVoiceRecording(\'' + verse.key + '\')" title="حذف التسجيل"><i class="fas fa-trash"></i></button>'
            : "") +
        "</div>" +
        '<div class="qh-attribution-note">تُحفظ التسجيلات محلياً على جهازك فقط للمقارنة والمراجعة الذاتية ولا تُرفع لأي خادم.</div>' +
      "</div>" +

      // Personal Note
      '<div class="qh-sheet-block">' +
        '<div class="qh-fp-label">ملاحظة شخصية (متشابهات أو تذكير)</div>' +
        '<div class="qh-note-row">' +
          '<input id="qhVerseNoteInput" type="text" class="qh-input" placeholder="اكتب ملاحظة للآية..." value="' + escapeHtml(rec.note || "") + '" />' +
          '<button class="qh-btn qh-btn--primary" onclick="TazkeerQuranHifz.saveSheetNote()">حفظ</button>' +
        "</div>" +
      "</div>";
  }

  async function sheetAction(action) {
    var data = global.TazkeerQuranData;
    var audio = global.TazkeerQuranAudio;
    var planner = global.TazkeerQuranPlanner;
    var verse = data ? data.getVerseByKey(_state.selectedSheetVerseKey) : null;
    if (!verse) return;

    if (action === "play" && audio) {
      audio.playVerse(verse.surah, verse.ayah, { scope: "verse", verseRepeat: 1 });
      closeVerseActionSheet();
    } else if (action === "repeat" && audio) {
      audio.playVerse(verse.surah, verse.ayah, { scope: "verse", verseRepeat: 3 });
      closeVerseActionSheet();
    } else if (action === "start_hifz") {
      var maxAyah = data.getAyahCountForSurah(verse.surah);
      _state.rangeStart = verse.ayah;
      _state.rangeEnd = Math.min(maxAyah, verse.ayah + 4);
      saveHifzPrefs();
      if (audio) audio.playRange(verse.surah, _state.rangeStart, _state.rangeEnd);
      closeVerseActionSheet();
      rerenderHost();
    } else if (action === "favorite" && planner) {
      var fav = planner.toggleFavorite(verse.key);
      if (typeof global.showNotification === "function") {
        global.showNotification(fav ? "تمت إضافة الآية إلى مفضلة الحفظ ⭐" : "تمت إزالة الآية من المفضلة");
      }
      renderVerseActionSheetBody();
      rerenderHost();
    } else if (action === "toggle_hide") {
      if (_state.hiddenVerses.has(verse.key)) {
        _state.hiddenVerses.delete(verse.key);
      } else {
        _state.hiddenVerses.add(verse.key);
        if (_state.testMode === "none") _state.testMode = "single";
      }
      _state.temporarilyRevealed.delete(verse.key);
      saveHifzPrefs();
      renderVerseActionSheetBody();
      rerenderHost();
    } else if (action === "tafsir") {
      _state.tafsirLoading = true;
      renderVerseActionSheetBody();
      _state.tafsirResult = await data.getVerseTafsir(verse.surah, verse.ayah);
      _state.tafsirLoading = false;
      renderVerseActionSheetBody();
    } else if (action === "copy") {
      var copyText = verse.text + " ﴿" + toArabic(verse.ayah) + "﴾ — سورة " + verse.surahName;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(copyText);
        }
        if (typeof global.showNotification === "function") {
          global.showNotification("تم نسخ الآية بنجاح 📋");
        }
      } catch (_) {}
      closeVerseActionSheet();
    } else if (action === "range_start") {
      var newEnd = Math.max(verse.ayah, _state.rangeEnd);
      setRangeBounds(verse.ayah, newEnd);
      if (typeof global.showNotification === "function") {
        global.showNotification("تم تحديد الآية " + toArabic(verse.ayah) + " كبداية المقطع");
      }
      closeVerseActionSheet();
    } else if (action === "range_end") {
      var newStart = Math.min(_state.rangeStart, verse.ayah);
      setRangeBounds(newStart, verse.ayah);
      if (typeof global.showNotification === "function") {
        global.showNotification("تم تحديد الآية " + toArabic(verse.ayah) + " كنهاية المقطع");
      }
      closeVerseActionSheet();
    }
  }

  function rateVerseStatus(verseKey, status) {
    if (!global.TazkeerQuranPlanner) return;
    global.TazkeerQuranPlanner.setVerseStatus(verseKey, status);
    renderVerseActionSheetBody();
    rerenderHost();
  }

  function saveSheetNote() {
    var input = document.getElementById("qhVerseNoteInput");
    if (!input || !_state.selectedSheetVerseKey || !global.TazkeerQuranPlanner) return;
    global.TazkeerQuranPlanner.setVerseNote(_state.selectedSheetVerseKey, input.value);
    if (typeof global.showNotification === "function") {
      global.showNotification("تم حفظ الملاحظة ✅");
    }
    rerenderHost();
  }

  // ── Strictly-Local Personal Voice Recorder (Mic Requested ONLY On Tap) ───

  async function startVoiceRecording(verseKey) {
    if (typeof navigator === "undefined" || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === "undefined") {
      if (typeof global.showNotification === "function") {
        global.showNotification("التسجيل الصوتي غير مدعوم على هذا الجهاز أو المتصفح.", "error");
      }
      return;
    }

    stopRecordingPlayback();
    if (global.TazkeerQuranAudio) global.TazkeerQuranAudio.pause();

    try {
      _mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      _recordedChunks = [];
      _mediaRecorder = new MediaRecorder(_mediaStream);
      _state.isRecording = true;
      _state.recordingVerseKey = verseKey;
      _state.recordingStartedAt = Date.now();

      _mediaRecorder.ondataavailable = function (ev) {
        if (ev.data && ev.data.size > 0) _recordedChunks.push(ev.data);
      };

      _mediaRecorder.onstop = async function () {
        var durationMs = Date.now() - _state.recordingStartedAt;
        var blob = new Blob(_recordedChunks, { type: _mediaRecorder.mimeType || "audio/webm" });
        if (blob.size > 0 && global.TazkeerQuranData) {
          await global.TazkeerQuranData.saveVoiceRecording(verseKey, blob, durationMs);
          _state.recordedKeys.add(verseKey);
          if (typeof global.showNotification === "function") {
            global.showNotification("تم حفظ تسجيلك الصوتي محلياً 🎙️");
          }
        }
        cleanupRecorderStream();
        _state.isRecording = false;
        _state.recordingVerseKey = null;
        renderVerseActionSheetBody();
        rerenderHost();
      };

      _mediaRecorder.start();
      renderVerseActionSheetBody();
    } catch (err) {
      cleanupRecorderStream();
      _state.isRecording = false;
      _state.recordingVerseKey = null;
      if (typeof global.showNotification === "function") {
        global.showNotification("لم يتم منح إذن الميكروفون. يمكنك التفعيل من إعدادات الجهاز عند الحاجة.", "error");
      }
      renderVerseActionSheetBody();
    }
  }

  function stopVoiceRecording() {
    if (_mediaRecorder && _mediaRecorder.state !== "inactive") {
      try { _mediaRecorder.stop(); } catch (_) {}
    } else {
      cleanupRecorderStream();
      _state.isRecording = false;
      _state.recordingVerseKey = null;
      renderVerseActionSheetBody();
    }
  }

  function cleanupRecorderStream() {
    if (_mediaStream) {
      _mediaStream.getTracks().forEach(function (t) { try { t.stop(); } catch (_) {} });
      _mediaStream = null;
    }
  }

  async function togglePlayVoiceRecording(verseKey) {
    if (_state.playingRecordingKey === verseKey) {
      stopRecordingPlayback();
      renderVerseActionSheetBody();
      return;
    }
    stopRecordingPlayback();
    if (!global.TazkeerQuranData) return;
    var rec = await global.TazkeerQuranData.getVoiceRecording(verseKey);
    if (!rec || !rec.blob) return;

    if (global.TazkeerQuranAudio) global.TazkeerQuranAudio.pause();
    _recordingBlobUrl = URL.createObjectURL(rec.blob);
    _recordingAudioEl = new Audio(_recordingBlobUrl);
    _state.playingRecordingKey = verseKey;
    _recordingAudioEl.onended = function () {
      stopRecordingPlayback();
      renderVerseActionSheetBody();
    };
    _recordingAudioEl.play().catch(function () {
      stopRecordingPlayback();
      renderVerseActionSheetBody();
    });
    renderVerseActionSheetBody();
  }

  function stopRecordingPlayback() {
    if (_recordingAudioEl) {
      try { _recordingAudioEl.pause(); } catch (_) {}
      _recordingAudioEl = null;
    }
    if (_recordingBlobUrl) {
      try { URL.revokeObjectURL(_recordingBlobUrl); } catch (_) {}
      _recordingBlobUrl = null;
    }
    _state.playingRecordingKey = null;
  }

  async function deleteVoiceRecording(verseKey) {
    stopRecordingPlayback();
    if (global.TazkeerQuranData) {
      await global.TazkeerQuranData.deleteVoiceRecording(verseKey);
    }
    _state.recordedKeys.delete(verseKey);
    if (typeof global.showNotification === "function") {
      global.showNotification("تم حذف التسجيل الصوتي المحلي.");
    }
    renderVerseActionSheetBody();
    rerenderHost();
  }

  // ── Mode E: Sequential Testing Controls ───────────────────────────────────

  function revealSequentialVerse() {
    _state.seqRevealed = true;
    rerenderHost();
  }

  function rateSequentialAndAdvance(status) {
    var data = global.TazkeerQuranData;
    var planner = global.TazkeerQuranPlanner;
    if (!data || !planner) return;
    var verses = data.getVersesInRange(_state.currentSurah, _state.rangeStart, _state.rangeEnd);
    var current = verses[_state.seqIndex];
    if (!current) return;

    planner.setVerseStatus(current.key, status);
    if (!_state.seqSummary) _state.seqSummary = { total: verses.length, mastered: 0, memorized: 0, partial: 0, revision: 0 };
    if (status === "MASTERED") _state.seqSummary.mastered++;
    else if (status === "MEMORIZED") _state.seqSummary.memorized++;
    else if (status === "IN_PROGRESS") _state.seqSummary.partial++;
    else _state.seqSummary.revision++;

    _state.seqIndex++;
    _state.seqRevealed = false;
    rerenderHost();
  }

  function restartSequentialTest() {
    _state.seqIndex = 0;
    _state.seqRevealed = false;
    _state.seqSummary = null;
    rerenderHost();
  }

  // ── Main Hifz Reader View Renderer ────────────────────────────────────────

  function rerenderHost() {
    var host = document.getElementById("qhHifzReaderHost");
    if (host) renderHifzView(host);
  }

  function renderHifzView(container) {
    if (!container) return;
    ensureAudioSync();

    var data = global.TazkeerQuranData;
    var audio = global.TazkeerQuranAudio;
    var planner = global.TazkeerQuranPlanner;

    if (!data || !data.isLoaded()) {
      container.innerHTML =
        '<div class="qh-loading-box"><i class="fas fa-spinner fa-spin"></i><p>جارٍ تحميل النص القرآني العثماني الموثّق...</p></div>';
      if (data) {
        data.ensureLoaded().then(refreshRecordedKeys).then(function () {
          renderHifzView(container);
        }).catch(function (err) {
          container.innerHTML = '<div class="qh-empty">' + escapeHtml(err && err.message || "تعذر تحميل النص القرآني") + "</div>";
        });
      }
      return;
    }

    var surah = data.getSurah(_state.currentSurah) || data.getSurah(1);
    var allSurahs = data.getAllSurahs();
    var audioSnap = audio ? audio.getState() : { reciter: { shortName: "" }, speed: 1, verseRepeat: 1, passageRepeat: 1 };
    var surahProg = planner ? planner.getSurahProgress(surah.number) : { memorized: 0, total: surah.ayahCount, percent: 0 };

    // Clamp range safely to surah bounds
    if (_state.rangeStart > surah.ayahCount) _state.rangeStart = 1;
    if (_state.rangeEnd > surah.ayahCount) _state.rangeEnd = surah.ayahCount;
    if (_state.rangeStart > _state.rangeEnd) _state.rangeStart = _state.rangeEnd;

    // Resolve active page within this surah
    var surahPages = getSurahPages(surah);
    var savedPage = _state.currentPage || _state.lastPageBySurah[surah.number] || surah.startPage;
    var activePage = resolveEffectivePage(surah, savedPage);
    _state.currentPage = activePage;
    var activePageIndex = 0;
    for (var pi = 0; pi < surahPages.length; pi++) {
      if (surahPages[pi].page === activePage) { activePageIndex = pi; break; }
    }
    var activePageMeta = surahPages[activePageIndex] || { page: surah.startPage, juz: surah.startJuz, firstAyah: 1, lastAyah: surah.ayahCount, count: surah.ayahCount };
    var hasMultiplePages = surahPages.length > 1;

    var vRep = audioSnap.verseRepeat === Infinity ? "inf" : audioSnap.verseRepeat;
    var pRep = audioSnap.passageRepeat === Infinity ? "inf" : audioSnap.passageRepeat;

    var visibleVerses = getVisibleVersesForScope(surah, {
      viewScope: _state.viewScope,
      currentPage: activePage,
      rangeStart: _state.rangeStart,
      rangeEnd: _state.rangeEnd
    });

    var pageOptionsHtml = surahPages.map(function (p, idx) {
      return '<option value="' + p.page + '"' + (p.page === activePage ? " selected" : "") + '>' +
        "وجه " + toArabic(idx + 1) + "/" + toArabic(surahPages.length) + " • ص " + toArabic(p.page) + " (" + toArabic(p.firstAyah) + "–" + toArabic(p.lastAyah) + ")" +
      "</option>";
    }).join("");

    var pagerBarHtml = (hasMultiplePages && _state.viewScope === "page" && _state.testMode !== "sequential")
      ? '<div class="qh-pager">' +
          '<button class="qh-btn qh-btn--sm" ' + (activePageIndex <= 0 ? "disabled" : "") + ' onclick="TazkeerQuranHifz.stepSurahPage(-1)"><i class="fas fa-chevron-right"></i> السابقة</button>' +
          '<select class="qh-select qh-select--sm qh-pager-select" aria-label="اختيار صفحة داخل السورة" onchange="TazkeerQuranHifz.goToSurahPage(this.value)">' +
            pageOptionsHtml +
          "</select>" +
          '<button class="qh-btn qh-btn--sm" ' + (activePageIndex >= surahPages.length - 1 ? "disabled" : "") + ' onclick="TazkeerQuranHifz.stepSurahPage(1)">التالية <i class="fas fa-chevron-left"></i></button>' +
        "</div>"
      : "";

    var contentBodyHtml = "";

    // Mode E: Focused Sequential Exam Card
    if (_state.testMode === "sequential") {
      var rangeVerses = data.getVersesInRange(surah.number, _state.rangeStart, _state.rangeEnd);
      var seqVerse = rangeVerses[_state.seqIndex] || null;
      if (!seqVerse) {
        var sum = _state.seqSummary || { total: rangeVerses.length, mastered: 0, memorized: 0, partial: 0, revision: 0 };
        contentBodyHtml =
          '<div class="pt-card qh-seq-card qh-seq-done">' +
            '<div class="qh-seq-icon"><i class="fas fa-award"></i></div>' +
            '<h3>أتممت اختبار المقطع!</h3>' +
            '<p class="qh-muted">سورة ' + surah.name + " (الآيات " + toArabic(_state.rangeStart) + " – " + toArabic(_state.rangeEnd) + ")</p>" +
            '<div class="qh-kpi-grid">' +
              '<div class="pt-card qh-kpi"><span class="qh-kpi__val">' + toArabic(sum.mastered + sum.memorized) + '</span><span class="qh-kpi__lbl">محفوظة</span></div>' +
              '<div class="pt-card qh-kpi"><span class="qh-kpi__val">' + toArabic(sum.partial + sum.revision) + '</span><span class="qh-kpi__lbl">تحتاج تثبيت</span></div>' +
            "</div>" +
            '<div class="qh-dl-actions" style="justify-content:center;margin-top:12px">' +
              '<button class="qh-btn qh-btn--primary" onclick="TazkeerQuranHifz.restartSequentialTest()"><i class="fas fa-rotate-right"></i> إعادة الاختبار</button>' +
              '<button class="qh-btn" onclick="TazkeerQuranHifz.setTestMode(\'none\')"><i class="fas fa-eye"></i> العودة للقراءة</button>' +
            "</div>" +
          "</div>";
      } else {
        var firstWord = data.extractFirstWord(seqVerse.text);
        contentBodyHtml =
          '<div class="pt-card qh-seq-card">' +
            '<div class="qh-seq-head">' +
              '<span class="qh-badge">الآية ' + toArabic(seqVerse.ayah) + " (" + toArabic(_state.seqIndex + 1) + " من " + toArabic(rangeVerses.length) + ")</span>" +
              '<button class="qh-btn qh-btn--sm" onclick="TazkeerQuranAudio.playVerse(' + seqVerse.surah + "," + seqVerse.ayah + ')"><i class="fas fa-volume-high"></i> استماع للتحقق</button>' +
            "</div>" +
            '<div class="qh-seq-stage">' +
              (_state.seqRevealed
                ? '<div class="qh-uthmani-text" style="font-size:' + _state.fontSize + 'px">' + seqVerse.text + ' <span class="qh-ayah-end">﴿' + toArabic(seqVerse.ayah) + "﴾</span></div>"
                : '<div class="qh-seq-hidden">' +
                    '<div class="qh-muted">تذكّر نص الآية ثم اضغط للإظهار والتحقق</div>' +
                    '<div class="qh-seq-cue">بداية الآية: <span class="qh-uthmani-inline">' + firstWord + " ...</span></div>" +
                    '<button class="qh-btn qh-btn--primary" onclick="TazkeerQuranHifz.revealSequentialVerse()"><i class="fas fa-eye"></i> إظهار الآية</button>' +
                  "</div>") +
            "</div>" +
            (_state.seqRevealed
              ? '<div class="qh-seq-rate">' +
                  '<div class="qh-fp-label">قيّم حفظك لهذه الآية بدقة:</div>' +
                  '<div class="qh-status-pills">' +
                    '<button class="qh-btn qh-btn--danger" onclick="TazkeerQuranHifz.rateSequentialAndAdvance(\'NEW\')">لم أحفظها بعد</button>' +
                    '<button class="qh-btn" onclick="TazkeerQuranHifz.rateSequentialAndAdvance(\'NEEDS_REVISION\')">أحتاج مراجعة</button>' +
                    '<button class="qh-btn" onclick="TazkeerQuranHifz.rateSequentialAndAdvance(\'IN_PROGRESS\')">محفوظة جزئيًا</button>' +
                    '<button class="qh-btn qh-btn--primary" onclick="TazkeerQuranHifz.rateSequentialAndAdvance(\'MASTERED\')">محفوظة بإتقان</button>' +
                  "</div>" +
                "</div>"
              : "") +
          "</div>";
      }
    } else if (_state.layoutMode === "mushaf") {
      // Compact Continuous Mushaf Flow (Visual Memorization — dramatically reduces scroll!)
      var showBasmalah = surah.bismillah && visibleVerses.length > 0 && visibleVerses[0].ayah === 1;
      var flowHtml = "";
      for (var mi = 0; mi < visibleVerses.length; mi++) {
        var mv = visibleVerses[mi];
        var mRec = planner ? planner.getVerseRecord(mv.key) : { status: "NEW", favorite: false };
        var mActive = _state.activeVerseKey === mv.key;
        var mInRange = mv.ayah >= _state.rangeStart && mv.ayah <= _state.rangeEnd;
        var mMask = getVerseDisplayMask(mv.key, mv.ayah, _state);

        var innerTxt = "";
        if (mMask === "full") {
          innerTxt = mv.text + ' <span class="qh-ayah-end">﴿' + toArabic(mv.ayah) + "﴾</span>";
        } else if (mMask === "first_word") {
          innerTxt = data.extractFirstWord(mv.text) + ' <span class="qh-inline-mask">•••</span> <span class="qh-ayah-end">﴿' + toArabic(mv.ayah) + "﴾</span>";
        } else if (mMask === "number_only") {
          innerTxt = '<span class="qh-inline-mask">﴿' + toArabic(mv.ayah) + "﴾</span>";
        } else {
          innerTxt = '<span class="qh-inline-mask">آية ' + toArabic(mv.ayah) + " مخفية</span>";
        }

        flowHtml +=
          '<span class="qh-inline-ayah' +
            (mActive ? " is-active-verse" : "") +
            (mInRange ? " is-in-range" : "") +
            (mMask !== "full" ? " is-masked" : "") +
            ' qh-inline-st--' + mRec.status.toLowerCase() +
            '" data-key="' + mv.key + '"' +
            ' onclick="TazkeerQuranHifz.handleVerseTap(' + mv.surah + "," + mv.ayah + ')"' +
            ' onpointerdown="TazkeerQuranHifz.onVersePointerDown(' + mv.surah + "," + mv.ayah + ')"' +
            ' onpointerup="TazkeerQuranHifz.onVersePointerUp()"' +
            ' onpointerleave="TazkeerQuranHifz.onVersePointerUp()">' +
            innerTxt +
          "</span> ";
      }

      var mushafHeaderBar = (hasMultiplePages && _state.viewScope === "page")
        ? '<div class="qh-mushaf-card__bar qh-mushaf-card__bar--pager">' +
            '<button class="qh-icon-sm qh-pager-arrow" ' + (activePageIndex <= 0 ? "disabled" : "") + ' onclick="TazkeerQuranHifz.stepSurahPage(-1)" title="الصفحة السابقة" aria-label="الصفحة السابقة"><i class="fas fa-chevron-right"></i></button>' +
            '<select class="qh-select qh-select--sm qh-pager-select" aria-label="اختيار صفحة داخل السورة" onchange="TazkeerQuranHifz.goToSurahPage(this.value)">' +
              pageOptionsHtml +
            "</select>" +
            '<button class="qh-icon-sm qh-pager-arrow" ' + (activePageIndex >= surahPages.length - 1 ? "disabled" : "") + ' onclick="TazkeerQuranHifz.stepSurahPage(1)" title="الصفحة التالية" aria-label="الصفحة التالية"><i class="fas fa-chevron-left"></i></button>' +
            '<button class="qh-icon-sm qh-icon-sm--primary" onclick="TazkeerQuranHifz.playCurrentPage()" title="تشغيل الصفحة" aria-label="تشغيل الصفحة"><i class="fas fa-play"></i></button>' +
          "</div>"
        : '<div class="qh-mushaf-card__bar">' +
            '<span><i class="fas fa-book-open"></i> ' +
              (_state.viewScope === "page"
                ? "صفحة " + toArabic(activePageMeta.page) + " • الآيات " + toArabic(activePageMeta.firstAyah) + "–" + toArabic(activePageMeta.lastAyah)
                : _state.viewScope === "range"
                  ? "المقطع (" + toArabic(_state.rangeStart) + "–" + toArabic(_state.rangeEnd) + ")"
                  : "سورة " + surah.name + " كاملة") +
            "</span>" +
            '<button class="qh-btn qh-btn--primary qh-btn--sm" onclick="' + (_state.viewScope === "page" ? "TazkeerQuranHifz.playCurrentPage()" : "TazkeerQuranHifz.playSelectedPassage()") + '">' +
              '<i class="fas fa-play"></i> ' + (_state.viewScope === "page" ? "تشغيل" : "تشغيل المقطع") +
            "</button>" +
          "</div>";

      contentBodyHtml =
        '<div class="pt-card qh-mushaf-card">' +
          mushafHeaderBar +
          (showBasmalah ? '<div class="qh-bismillah qh-bismillah--inline">' + surah.bismillah + "</div>" : "") +
          '<div class="qh-mushaf-flow" style="font-size:' + _state.fontSize + 'px">' + flowHtml + "</div>" +
          '<div class="qh-mushaf-hint"><i class="fas fa-hand-pointer"></i> انقر للاستماع • اضغط مطوّلاً للتفسير والتكرار والتقييم</div>' +
        "</div>" +
        pagerBarHtml;
    } else {
      // Verse Cards Layout (Paginated cleanly by active scope!)
      var listHtml = "";
      if (surah.bismillah && visibleVerses.length > 0 && visibleVerses[0].ayah === 1) {
        listHtml += '<div class="qh-bismillah">' + surah.bismillah + "</div>";
      }
      for (var i = 0; i < visibleVerses.length; i++) {
        var v = visibleVerses[i];
        var vRec = planner ? planner.getVerseRecord(v.key) : { status: "NEW", favorite: false, note: "" };
        var isActive = _state.activeVerseKey === v.key;
        var inRange = v.ayah >= _state.rangeStart && v.ayah <= _state.rangeEnd;
        var mask = getVerseDisplayMask(v.key, v.ayah, _state);
        var hasVoice = _state.recordedKeys.has(v.key);

        var verseTextHtml = "";
        if (mask === "full") {
          verseTextHtml = '<span class="qh-uthmani-text" style="font-size:' + _state.fontSize + 'px">' + v.text + ' <span class="qh-ayah-end">﴿' + toArabic(v.ayah) + "﴾</span></span>";
        } else if (mask === "first_word") {
          verseTextHtml =
            '<span class="qh-uthmani-text" style="font-size:' + _state.fontSize + 'px">' +
              data.extractFirstWord(v.text) +
              ' <span class="qh-mask-pill">اضغط لإظهار بقية الآية</span>' +
              ' <span class="qh-ayah-end">﴿' + toArabic(v.ayah) + "﴾</span>" +
            "</span>";
        } else if (mask === "number_only") {
          verseTextHtml =
            '<div class="qh-hidden-prompt"><span class="qh-ayah-end">﴿' + toArabic(v.ayah) + '﴾</span> <span>آية مخفية — اضغط للكشف والتحقق</span></div>';
        } else {
          verseTextHtml =
            '<div class="qh-hidden-prompt"><i class="fas fa-eye-slash"></i> <span>الآية ' + toArabic(v.ayah) + " مخفية — اضغط لإظهارها</span></div>";
        }

        listHtml +=
          '<div class="qh-verse' +
            (isActive ? " is-active-verse" : "") +
            (inRange ? " is-in-range" : "") +
            (mask !== "full" ? " is-masked" : "") +
            '" data-key="' + v.key + '" data-status="' + vRec.status + '"' +
            ' onclick="TazkeerQuranHifz.handleVerseTap(' + v.surah + "," + v.ayah + ')"' +
            ' onpointerdown="TazkeerQuranHifz.onVersePointerDown(' + v.surah + "," + v.ayah + ')"' +
            ' onpointerup="TazkeerQuranHifz.onVersePointerUp()"' +
            ' onpointerleave="TazkeerQuranHifz.onVersePointerUp()">' +
            '<div class="qh-verse__top">' +
              '<div class="qh-verse__badges">' +
                '<span class="qh-status-dot qh-status--' + vRec.status.toLowerCase() + '" title="' + (planner ? planner.STATUS_LABELS[vRec.status] : "") + '"></span>' +
                '<span class="qh-verse__num">آية ' + toArabic(v.ayah) + " • ص " + toArabic(v.page) + "</span>" +
                (v.sajda ? '<span class="qh-tag-gold">سجدة</span>' : "") +
                (vRec.favorite ? '<i class="fas fa-star qh-ico-gold" title="مفضلة"></i>' : "") +
                (hasVoice ? '<i class="fas fa-microphone qh-ico-em" title="يوجد تسجيل صوتي"></i>' : "") +
                (vRec.note ? '<i class="fas fa-sticky-note qh-ico-muted" title="ملاحظة"></i>' : "") +
              "</div>" +
              '<button class="qh-verse__menu-btn" onclick="event.stopPropagation(); TazkeerQuranHifz.openVerseActionSheet(' + v.surah + "," + v.ayah + ')" aria-label="خيارات الآية ' + toArabic(v.ayah) + '">' +
                '<i class="fas fa-ellipsis-vertical"></i>' +
              "</button>" +
            "</div>" +
            '<div class="qh-verse__body">' + verseTextHtml + "</div>" +
          "</div>";
      }
      contentBodyHtml = pagerBarHtml + '<div class="qh-verse-list">' + listHtml + "</div>" + pagerBarHtml;
    }

    container.innerHTML =
      '<div class="qh-hifz">' +
        // 1. Ultra-Compact 2-Row Hifz Header Card
        '<div class="pt-card qh-hifz-head">' +
          '<div class="qh-hifz-head__top">' +
            '<select class="qh-select qh-select--sm qh-surah-select" aria-label="اختيار السورة" onchange="TazkeerQuranHifz.changeSurah(this.value)">' +
              allSurahs.map(function (s) {
                return '<option value="' + s.number + '"' + (s.number === surah.number ? " selected" : "") + ">" + toArabic(s.number) + ". سورة " + s.name + " (" + toArabic(s.ayahCount) + ")</option>";
              }).join("") +
            "</select>" +
            '<div class="qh-hifz-head__btns">' +
              '<button class="qh-icon-sm" onclick="TazkeerQuranHifz.adjustFontSize(-2)" title="تصغير الخط" aria-label="تصغير الخط"><i class="fas fa-minus"></i></button>' +
              '<button class="qh-icon-sm" onclick="TazkeerQuranHifz.adjustFontSize(2)" title="تكبير الخط" aria-label="تكبير الخط"><i class="fas fa-plus"></i></button>' +
              '<button class="qh-icon-sm' + (_state.controlsOpen ? " is-active" : "") + '" onclick="TazkeerQuranHifz.toggleControlsPanel()" title="أدوات الحفظ والتكرار والانتقال" aria-label="أدوات الحفظ"><i class="fas fa-sliders"></i></button>' +
            "</div>" +
          "</div>" +

          // Compact View Scope (Page / Range / Full) + Single Layout Toggle Button
          '<div class="qh-view-toolbar">' +
            '<div class="qh-pill-group" role="group" aria-label="نطاق العرض">' +
              '<button class="qh-mini-tab' + (_state.viewScope === "page" ? " is-active" : "") + '" onclick="TazkeerQuranHifz.setViewScope(\'page\')">بالصفحة</button>' +
              '<button class="qh-mini-tab' + (_state.viewScope === "range" ? " is-active" : "") + '" onclick="TazkeerQuranHifz.setViewScope(\'range\')">المقطع</button>' +
              '<button class="qh-mini-tab' + (_state.viewScope === "surah" ? " is-active" : "") + '" onclick="TazkeerQuranHifz.setViewScope(\'surah\')">السورة</button>' +
            "</div>" +
            '<button class="qh-icon-sm" onclick="TazkeerQuranHifz.setLayoutMode(\'' + (_state.layoutMode === "mushaf" ? "cards" : "mushaf") + '\')" title="' + (_state.layoutMode === "mushaf" ? "التبديل لعرض البطاقات" : "التبديل للعرض المصحفي") + '" aria-label="تبديل نمط العرض"><i class="fas ' + (_state.layoutMode === "mushaf" ? "fa-list" : "fa-align-justify") + '"></i></button>' +
          "</div>" +

          '<div class="qh-hifz-meta-row">' +
            '<span><i class="fas fa-book-open"></i> ج ' + toArabic(activePageMeta.juz) + " • ص " + toArabic(activePageMeta.page) + "</span>" +
            '<span><i class="fas fa-microphone"></i> ' + (audioSnap.reciter ? audioSnap.reciter.shortName : "") + "</span>" +
            '<span><i class="fas fa-check-circle"></i> ' + toArabic(surahProg.percent) + "٪</span>" +
          "</div>" +
          '<div class="pt-bar"><div class="pt-bar__fill" style="width:' + surahProg.percent + '%"></div></div>' +
        "</div>" +

        // Listen & Repeat Live Countdown Banner
        '<div id="qhHifzListenRepeatBanner" class="qh-listen-banner hidden"></div>' +

        // 2. Expandable Tools Panel (Opened via Sliders Icon — zero wasted height when collapsed!)
        (_state.controlsOpen
          ? '<div class="pt-card qh-controls-panel">' +
              (surah.ayahCount > 15
                ? '<div class="qh-quick-jump">' +
                    '<span class="qh-muted"><i class="fas fa-bolt"></i> انتقال سريع لآية:</span>' +
                    '<input id="qhQuickJumpInput" type="number" min="1" max="' + surah.ayahCount + '" placeholder="١ – ' + toArabic(surah.ayahCount) + '" onkeydown="if(event.key===\'Enter\') TazkeerQuranHifz.jumpToAyah(this.value)" />' +
                    '<button class="qh-btn qh-btn--sm" onclick="TazkeerQuranHifz.jumpToAyah(document.getElementById(\'qhQuickJumpInput\').value)">انتقال</button>' +
                  "</div>"
                : "") +
              '<div class="qh-range-bar">' +
                '<label><span>من آية</span><input id="qhRangeStartInput" type="number" min="1" max="' + surah.ayahCount + '" value="' + _state.rangeStart + '" onchange="TazkeerQuranHifz.setRangeBounds(this.value, document.getElementById(\'qhRangeEndInput\').value)" /></label>' +
                '<label><span>إلى آية</span><input id="qhRangeEndInput" type="number" min="1" max="' + surah.ayahCount + '" value="' + _state.rangeEnd + '" onchange="TazkeerQuranHifz.setRangeBounds(document.getElementById(\'qhRangeStartInput\').value, this.value)" /></label>' +
                '<button class="qh-btn qh-btn--primary" onclick="TazkeerQuranHifz.playSelectedPassage()"><i class="fas fa-play"></i> تشغيل المقطع</button>' +
              "</div>" +

              '<div class="qh-ctrl-grid">' +
                '<div>' +
                  '<div class="qh-fp-label">تكرار الآية</div>' +
                  '<div class="qh-chip-row">' +
                    [1, 3, 5, 10, "inf"].map(function (v) {
                      var arg = v === "inf" ? "'inf'" : v;
                      return '<button class="qh-chip' + (vRep === v ? " is-active" : "") + '" onclick="TazkeerQuranAudio.setVerseRepeat(' + arg + '); TazkeerQuranHifz.rerenderHost()">' + (v === "inf" ? "∞" : toArabic(v)) + "</button>";
                    }).join("") +
                  "</div>" +
                "</div>" +
                '<div>' +
                  '<div class="qh-fp-label">تكرار المقطع</div>' +
                  '<div class="qh-chip-row">' +
                    [1, 3, 5, 10, "inf"].map(function (v) {
                      var arg = v === "inf" ? "'inf'" : v;
                      return '<button class="qh-chip' + (pRep === v ? " is-active" : "") + '" onclick="TazkeerQuranAudio.setPassageRepeat(' + arg + '); TazkeerQuranHifz.rerenderHost()">' + (v === "inf" ? "∞" : toArabic(v)) + "</button>";
                    }).join("") +
                  "</div>" +
                "</div>" +
              "</div>" +

              '<div class="qh-ctrl-grid">' +
                '<div>' +
                  '<div class="qh-fp-label">سرعة التلاوة</div>' +
                  '<div class="qh-chip-row">' +
                    (audio ? audio.ALLOWED_SPEEDS : [0.75, 1, 1.25, 1.5]).map(function (sp) {
                      return '<button class="qh-chip' + (audioSnap.speed === sp ? " is-active" : "") + '" onclick="TazkeerQuranAudio.setSpeed(' + sp + '); TazkeerQuranHifz.rerenderHost()">' + sp + "x</button>";
                    }).join("") +
                  "</div>" +
                "</div>" +
                '<div>' +
                  '<div class="qh-fp-label">القارئ</div>' +
                  '<select class="qh-select qh-select--sm" onchange="TazkeerQuranAudio.setReciter(this.value); TazkeerQuranHifz.rerenderHost()">' +
                    (audio ? audio.RECITERS : []).map(function (r) {
                      return '<option value="' + r.id + '"' + (audioSnap.reciter && audioSnap.reciter.id === r.id ? " selected" : "") + ">" + r.shortName + "</option>";
                    }).join("") +
                  "</select>" +
                "</div>" +
              "</div>" +

              // "اسمع وكرر" (Listen & Repeat) Controls
              '<div class="qh-lr-box">' +
                '<label class="qh-toggle-row">' +
                  '<span><i class="fas fa-microphone-lines"></i> وضع «اسمع وكرر» (مهلة ترديد بعد كل آية)</span>' +
                  '<input type="checkbox"' + (audioSnap.listenRepeatEnabled ? " checked" : "") + ' onchange="TazkeerQuranAudio.setListenRepeat({ enabled: this.checked }); TazkeerQuranHifz.rerenderHost()" />' +
                "</label>" +
                (audioSnap.listenRepeatEnabled
                  ? '<div class="qh-lr-options">' +
                      '<div class="qh-chip-row">' +
                        '<button class="qh-chip' + (audioSnap.listenRepeatMode === "timer" ? " is-active" : "") + '" onclick="TazkeerQuranAudio.setListenRepeat({ mode: \'timer\' }); TazkeerQuranHifz.rerenderHost()">مهلة تلقائية (' + toArabic(audioSnap.listenRepeatPauseSec) + ' ث)</button>' +
                        '<button class="qh-chip' + (audioSnap.listenRepeatMode === "manual" ? " is-active" : "") + '" onclick="TazkeerQuranAudio.setListenRepeat({ mode: \'manual\' }); TazkeerQuranHifz.rerenderHost()">انتقال يدوي</button>' +
                      "</div>" +
                      (audioSnap.listenRepeatMode === "timer"
                        ? '<input type="range" min="2" max="15" value="' + audioSnap.listenRepeatPauseSec + '" oninput="TazkeerQuranAudio.setListenRepeat({ pauseSec: Number(this.value) }); TazkeerQuranHifz.rerenderHost()" />'
                        : "") +
                    "</div>"
                  : "") +
              "</div>" +
            "</div>"
          : "") +

        // 3. Testing & Hidden-Verse Mode Strip
        '<div class="qh-test-strip">' +
          TEST_MODES.map(function (m) {
            return '<button class="qh-test-chip' + (_state.testMode === m.id ? " is-active" : "") + '" onclick="TazkeerQuranHifz.setTestMode(\'' + m.id + '\')">' +
              '<i class="fas ' + m.icon + '"></i> ' + m.label +
            "</button>";
          }).join("") +
        "</div>" +

        (_state.testMode !== "none" && _state.testMode !== "sequential"
          ? '<div class="qh-test-helper">' +
              '<span>اضغط على أي آية مخفية لكشفها ومراجعة حفظك.</span>' +
              '<div style="display:flex;gap:6px">' +
                '<button class="qh-btn qh-btn--sm" onclick="TazkeerQuranHifz.revealAllTemporary()">إظهار الكل</button>' +
                '<button class="qh-btn qh-btn--sm" onclick="TazkeerQuranHifz.hideAllAgain()">إخفاء مجدداً</button>' +
              "</div>" +
            "</div>"
          : "") +

        // 4. Main Verse / Exam Content
        contentBodyHtml +
      "</div>";
  }

  var api = {
    HIFZ_STATE_KEY: HIFZ_STATE_KEY,
    TEST_MODES: TEST_MODES,

    getVerseDisplayMask: getVerseDisplayMask,
    getSurahPages: getSurahPages,
    resolveEffectivePage: resolveEffectivePage,
    getVisibleVersesForScope: getVisibleVersesForScope,
    getState: function () { return _state; },

    openSurah: openSurah,
    changeSurah: changeSurah,
    setViewScope: setViewScope,
    setLayoutMode: setLayoutMode,
    goToSurahPage: goToSurahPage,
    stepSurahPage: stepSurahPage,
    jumpToAyah: jumpToAyah,
    playCurrentPage: playCurrentPage,
    adjustFontSize: adjustFontSize,
    toggleControlsPanel: toggleControlsPanel,
    setTestMode: setTestMode,
    setRangeBounds: setRangeBounds,
    playSelectedPassage: playSelectedPassage,
    revealAllTemporary: revealAllTemporary,
    hideAllAgain: hideAllAgain,

    handleVerseTap: handleVerseTap,
    onVersePointerDown: onVersePointerDown,
    onVersePointerUp: onVersePointerUp,
    openVerseActionSheet: openVerseActionSheet,
    closeVerseActionSheet: closeVerseActionSheet,
    sheetAction: sheetAction,
    rateVerseStatus: rateVerseStatus,
    saveSheetNote: saveSheetNote,

    startVoiceRecording: startVoiceRecording,
    stopVoiceRecording: stopVoiceRecording,
    togglePlayVoiceRecording: togglePlayVoiceRecording,
    deleteVoiceRecording: deleteVoiceRecording,

    revealSequentialVerse: revealSequentialVerse,
    rateSequentialAndAdvance: rateSequentialAndAdvance,
    restartSequentialTest: restartSequentialTest,

    renderHifzView: renderHifzView,
    rerenderHost: rerenderHost
  };

  global.TazkeerQuranHifz = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
