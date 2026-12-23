/**
 * ============================================================================
 * Tazkeer — Centralized Quran Audio Engine & Global Mini Player
 * ============================================================================
 * - Single authoritative player shared by Hifz Mode & Audio Library.
 * - Routes transparently to Native Android Media3 (`Capacitor.Plugins.QuranAudio`)
 *   when running on Android, and HTML5 Audio + MediaSession API on Web/PWA.
 * - Resolves offline downloaded audio BEFORE streaming over network.
 * - Supports exact verse playback, ordered Surah/range queues, repeat (1/3/5/10/∞),
 *   range repeat, "اسمع وكرر" (timer or manual), speed (0.75x–1.5x preserving pitch),
 *   sleep timer, and persistent global Mini Player + Full Player sheet.
 * - Independent persistence (`tazkeer_quran_audio_v1`); never alters Khatmah or
 *   auto-marks memorization status.
 */
(function (global) {
  "use strict";

  var AUDIO_STATE_KEY = "tazkeer_quran_audio_v1";
  var ALLOWED_SPEEDS = [0.75, 1, 1.25, 1.5];

  /**
   * Verified reciter catalogue (EveryAyah verse-by-verse MP3 endpoints verified HTTP 200).
   * Note: `approxBytesPerAyah` is a bitrate-derived estimate (~12–16s avg ayah) for
   * pre-download planning only — NOT a guaranteed fixed size.
   */
  var RECITERS = [
    {
      id: "husary_muallim",
      name: "محمود خليل الحصري (المعلم)",
      shortName: "الحصري المعلم",
      style: "معلم للتلقين والحفظ",
      riwayah: "حفص عن عاصم",
      bitrateKbps: 128,
      approxBytesPerAyah: 235000,
      recommendedForHifz: true,
      baseUrl: "https://everyayah.com/data/Husary_Muallim_128kbps",
      sourceName: "EveryAyah.com",
      sourceUrl: "https://everyayah.com",
      licensingNote: "مصدر عام للبث الصوتي آية بآية عبر EveryAyah.com للاستخدام الشخصي والتعليمي؛ يُنصح بمراجعة حقوق إعادة التوزيع التجاري قبل النشر التجاري الواسع."
    },
    {
      id: "husary_murattal",
      name: "محمود خليل الحصري (المرتل)",
      shortName: "الحصري المرتل",
      style: "مرتل متقن",
      riwayah: "حفص عن عاصم",
      bitrateKbps: 128,
      approxBytesPerAyah: 195000,
      recommendedForHifz: true,
      baseUrl: "https://everyayah.com/data/Husary_128kbps",
      sourceName: "EveryAyah.com",
      sourceUrl: "https://everyayah.com",
      licensingNote: "مصدر عام للبث الصوتي آية بآية عبر EveryAyah.com للاستخدام الشخصي والتعليمي."
    },
    {
      id: "minshawy_murattal",
      name: "محمد صديق المنشاوي (المرتل)",
      shortName: "المنشاوي المرتل",
      style: "مرتل خاشع",
      riwayah: "حفص عن عاصم",
      bitrateKbps: 128,
      approxBytesPerAyah: 190000,
      recommendedForHifz: true,
      baseUrl: "https://everyayah.com/data/Minshawy_Murattal_128kbps",
      sourceName: "EveryAyah.com",
      sourceUrl: "https://everyayah.com",
      licensingNote: "مصدر عام للبث الصوتي آية بآية عبر EveryAyah.com للاستخدام الشخصي والتعليمي."
    },
    {
      id: "alafasy",
      name: "مشاري راشد العفاسي",
      shortName: "العفاسي",
      style: "مرتل واضح المخارج",
      riwayah: "حفص عن عاصم",
      bitrateKbps: 128,
      approxBytesPerAyah: 185000,
      recommendedForHifz: false,
      baseUrl: "https://everyayah.com/data/Alafasy_128kbps",
      sourceName: "EveryAyah.com",
      sourceUrl: "https://everyayah.com",
      licensingNote: "مصدر عام للبث الصوتي آية بآية عبر EveryAyah.com للاستخدام الشخصي والتعليمي."
    },
    {
      id: "abdulbasit_murattal",
      name: "عبد الباسط عبد الصمد (المرتل)",
      shortName: "عبد الباسط",
      style: "مرتل عالي الجودة",
      riwayah: "حفص عن عاصم",
      bitrateKbps: 192,
      approxBytesPerAyah: 270000,
      recommendedForHifz: false,
      baseUrl: "https://everyayah.com/data/Abdul_Basit_Murattal_192kbps",
      sourceName: "EveryAyah.com",
      sourceUrl: "https://everyayah.com",
      licensingNote: "مصدر عام للبث الصوتي آية بآية عبر EveryAyah.com للاستخدام الشخصي والتعليمي."
    }
  ];

  // ── State ─────────────────────────────────────────────────────────────────

  function loadPersistedPrefs() {
    var fallback = {
      reciterId: "husary_muallim",
      speed: 1,
      lastSurah: 1,
      lastAyah: 1,
      verseRepeat: 1,
      passageRepeat: 1,
      repeatSurah: false,
      listenRepeatEnabled: false,
      listenRepeatMode: "timer", // "timer" | "manual"
      listenRepeatPauseSec: 5
    };
    try {
      var parsed = global.SafeStorage
        ? global.SafeStorage.getJSON(AUDIO_STATE_KEY)
        : (typeof localStorage !== "undefined" ? JSON.parse(localStorage.getItem(AUDIO_STATE_KEY) || "null") : null);
      if (parsed && typeof parsed === "object") {
        return Object.assign({}, fallback, parsed);
      }
    } catch (_) {}
    return fallback;
  }

  function savePersistedPrefs() {
    var payload = {
      reciterId: state.reciterId,
      speed: state.speed,
      lastSurah: state.currentSurah || 1,
      lastAyah: state.currentAyah || 1,
      verseRepeat: state.verseRepeat === Infinity ? "inf" : state.verseRepeat,
      passageRepeat: state.passageRepeat === Infinity ? "inf" : state.passageRepeat,
      repeatSurah: state.repeatSurah,
      listenRepeatEnabled: state.listenRepeatEnabled,
      listenRepeatMode: state.listenRepeatMode,
      listenRepeatPauseSec: state.listenRepeatPauseSec
    };
    try {
      if (global.SafeStorage) {
        global.SafeStorage.setJSON(AUDIO_STATE_KEY, payload);
      } else if (typeof localStorage !== "undefined") {
        localStorage.setItem(AUDIO_STATE_KEY, JSON.stringify(payload));
      }
    } catch (_) {}
  }

  var initialPrefs = loadPersistedPrefs();

  var state = {
    reciterId: getReciterById(initialPrefs.reciterId) ? initialPrefs.reciterId : RECITERS[0].id,
    status: "idle", // "idle" | "loading" | "playing" | "paused" | "waiting_repeat" | "error"
    error: null,
    isOfflineSource: false,

    // Active track
    currentSurah: initialPrefs.lastSurah || 1,
    currentAyah: initialPrefs.lastAyah || 1,
    currentKey: (initialPrefs.lastSurah || 1) + ":" + (initialPrefs.lastAyah || 1),
    currentTime: 0,
    duration: 0,
    speed: ALLOWED_SPEEDS.indexOf(initialPrefs.speed) !== -1 ? initialPrefs.speed : 1,

    // Queue & scope
    queue: [], // Array of { surah, ayah, key }
    queueIndex: -1,
    playScope: "verse", // "verse" | "range" | "surah"

    // Repeat controls
    verseRepeat: initialPrefs.verseRepeat === "inf" ? Infinity : Math.max(1, Number(initialPrefs.verseRepeat) || 1),
    verseRepeatDone: 0,
    passageRepeat: initialPrefs.passageRepeat === "inf" ? Infinity : Math.max(1, Number(initialPrefs.passageRepeat) || 1),
    passageRepeatDone: 0,
    repeatSurah: Boolean(initialPrefs.repeatSurah),

    // "اسمع وكرر" (Listen & Repeat)
    listenRepeatEnabled: Boolean(initialPrefs.listenRepeatEnabled),
    listenRepeatMode: initialPrefs.listenRepeatMode === "manual" ? "manual" : "timer",
    listenRepeatPauseSec: Math.min(15, Math.max(2, Number(initialPrefs.listenRepeatPauseSec) || 5)),
    listenRepeatRemainingSec: 0,

    // Sleep timer
    sleepTimerMode: "off", // "off" | "minutes" | "end_of_surah"
    sleepTimerEndsAt: 0,
    sleepTimerRemainingSec: 0,

    // Mini player UI state
    miniPlayerDismissed: true,
    fullPlayerOpen: false
  };

  var _listeners = new Set();
  var _htmlAudio = null;
  var _preloadAudio = null;
  var _activeBlobUrl = null;
  var _listenRepeatInterval = null;
  var _sleepTimerInterval = null;
  var _nativeBound = false;
  var _playToken = 0;

  // ── Helpers ───────────────────────────────────────────────────────────────

  function getReciterById(id) {
    for (var i = 0; i < RECITERS.length; i++) {
      if (RECITERS[i].id === id) return RECITERS[i];
    }
    return null;
  }

  function getActiveReciter() {
    return getReciterById(state.reciterId) || RECITERS[0];
  }

  function getRemoteVerseUrl(reciterId, surah, ayah) {
    var reciter = getReciterById(reciterId) || RECITERS[0];
    var file = global.TazkeerQuranData
      ? global.TazkeerQuranData.formatAudioFileName(surah, ayah)
      : String(surah).padStart(3, "0") + String(ayah).padStart(3, "0") + ".mp3";
    return reciter.baseUrl + "/" + file;
  }

  function getNativePlugin() {
    if (
      global.Capacitor &&
      typeof global.Capacitor.isNativePlatform === "function" &&
      global.Capacitor.isNativePlatform() &&
      global.Capacitor.Plugins &&
      global.Capacitor.Plugins.QuranAudio
    ) {
      return global.Capacitor.Plugins.QuranAudio;
    }
    return null;
  }

  function formatTime(seconds) {
    var s = Math.max(0, Math.floor(Number(seconds) || 0));
    var mins = Math.floor(s / 60);
    var secs = s % 60;
    return String(mins) + ":" + String(secs).padStart(2, "0");
  }

  function toArabic(num) {
    if (global.TazkeerQuranData) return global.TazkeerQuranData.toArabicDigits(num);
    return String(num);
  }

  function getSurahTitle(surahNum) {
    if (global.TazkeerQuranData && global.TazkeerQuranData.isLoaded()) {
      var s = global.TazkeerQuranData.getSurah(surahNum);
      if (s) return "سورة " + s.name;
    }
    if (typeof SURAH_DATA !== "undefined" && Array.isArray(SURAH_DATA)) {
      var found = SURAH_DATA[surahNum - 1];
      if (found) return "سورة " + found.name;
    }
    return "سورة " + toArabic(surahNum);
  }

  function getSnapshot() {
    return Object.assign({}, state, {
      reciter: getActiveReciter(),
      surahTitle: getSurahTitle(state.currentSurah),
      queueLength: state.queue.length
    });
  }

  function emit() {
    var snap = getSnapshot();
    _listeners.forEach(function (fn) {
      try { fn(snap); } catch (e) { console.warn("[QuranAudio] listener error:", e); }
    });
    renderMiniPlayer();
    if (state.fullPlayerOpen) {
      renderFullPlayerSheet();
    }
  }

  function subscribe(listener) {
    if (typeof listener === "function") {
      _listeners.add(listener);
      return function () { _listeners.delete(listener); };
    }
    return function () {};
  }

  // ── Pure Queue & Repeat Decision Logic (Unit-Testable) ───────────────────

  function buildQueueForScope(scope, surah, startAyah, endAyah) {
    var data = global.TazkeerQuranData;
    var maxAyah = data ? data.getAyahCountForSurah(surah) : 7;
    if (!maxAyah) return [];
    var s = Number(surah);
    var a1 = Math.max(1, Math.min(maxAyah, Number(startAyah) || 1));
    var a2 = scope === "verse"
      ? a1
      : scope === "surah"
        ? maxAyah
        : Math.max(a1, Math.min(maxAyah, Number(endAyah) || maxAyah));

    var queue = [];
    for (var a = a1; a <= a2; a++) {
      queue.push({ surah: s, ayah: a, key: s + ":" + a });
    }
    return queue;
  }

  /**
   * Pure transition decision when current verse finishes playing.
   * Returns:
   *  - { action: "repeat_verse" }
   *  - { action: "next_verse", nextIndex }
   *  - { action: "repeat_passage", nextIndex: 0 }
   *  - { action: "stop", reason }
   */
  function computeNextTransition(currentState) {
    var vDone = (currentState.verseRepeatDone || 0) + 1;
    var vTarget = currentState.verseRepeat || 1;
    if (vTarget === Infinity || vDone < vTarget) {
      return { action: "repeat_verse", verseRepeatDone: vDone };
    }

    var idx = currentState.queueIndex;
    var len = Array.isArray(currentState.queue) ? currentState.queue.length : 0;
    if (idx + 1 < len) {
      return { action: "next_verse", nextIndex: idx + 1, verseRepeatDone: 0 };
    }

    // Reached end of queue
    if (currentState.sleepTimerMode === "end_of_surah") {
      return { action: "stop", reason: "sleep_timer" };
    }

    if (currentState.playScope === "range") {
      var pDone = (currentState.passageRepeatDone || 0) + 1;
      var pTarget = currentState.passageRepeat || 1;
      if (pTarget === Infinity || pDone < pTarget) {
        return { action: "repeat_passage", nextIndex: 0, passageRepeatDone: pDone, verseRepeatDone: 0 };
      }
    } else if (currentState.playScope === "surah" && currentState.repeatSurah) {
      return { action: "repeat_passage", nextIndex: 0, passageRepeatDone: (currentState.passageRepeatDone || 0) + 1, verseRepeatDone: 0 };
    }

    return { action: "stop", reason: "completed" };
  }

  // ── Timers: Listen & Repeat + Sleep Timer ─────────────────────────────────

  function clearListenRepeatTimer() {
    if (_listenRepeatInterval) {
      clearInterval(_listenRepeatInterval);
      _listenRepeatInterval = null;
    }
    state.listenRepeatRemainingSec = 0;
  }

  function clearSleepTimer() {
    if (_sleepTimerInterval) {
      clearInterval(_sleepTimerInterval);
      _sleepTimerInterval = null;
    }
    state.sleepTimerMode = "off";
    state.sleepTimerEndsAt = 0;
    state.sleepTimerRemainingSec = 0;
  }

  function setSleepTimer(option) {
    clearSleepTimer();
    if (!option || option === "off" || option === 0) {
      emit();
      return;
    }
    if (option === "end_of_surah") {
      state.sleepTimerMode = "end_of_surah";
      emit();
      return;
    }
    var mins = Number(option);
    if (mins > 0) {
      state.sleepTimerMode = "minutes";
      state.sleepTimerEndsAt = Date.now() + mins * 60 * 1000;
      state.sleepTimerRemainingSec = mins * 60;
      _sleepTimerInterval = setInterval(function () {
        var rem = Math.max(0, Math.ceil((state.sleepTimerEndsAt - Date.now()) / 1000));
        state.sleepTimerRemainingSec = rem;
        if (rem <= 0) {
          clearSleepTimer();
          pause();
          if (typeof global.showNotification === "function") {
            global.showNotification("تم إيقاف التلاوة تلقائياً بانتهاء مؤقت النوم 🌙");
          }
        } else {
          emit();
        }
      }, 1000);
      emit();
    }
  }

  // ── Native Android Bridge Initialization ──────────────────────────────────

  function bindNativeListeners() {
    var plugin = getNativePlugin();
    if (!plugin || _nativeBound) return;
    _nativeBound = true;

    try {
      if (typeof plugin.initializePlayer === "function") {
        plugin.initializePlayer().catch(function () {});
      }
      if (typeof plugin.addListener === "function") {
        plugin.addListener("playbackState", function (ev) {
          if (!ev) return;
          if (typeof ev.currentTime === "number") state.currentTime = ev.currentTime;
          if (typeof ev.duration === "number") state.duration = ev.duration;
          if (ev.state === "playing") {
            state.status = "playing";
            state.error = null;
          } else if (ev.state === "paused") {
            if (state.status !== "waiting_repeat") state.status = "paused";
          } else if (ev.state === "buffering") {
            state.status = "loading";
          } else if (ev.state === "ended") {
            handleCurrentTrackEnded();
            return;
          } else if (ev.state === "error") {
            state.status = "error";
            state.error = ev.message || "تعذر تشغيل التلاوة الصوتية";
          }
          emit();
        });
        plugin.addListener("remoteCommand", function (ev) {
          if (!ev || !ev.command) return;
          if (ev.command === "next") next();
          else if (ev.command === "previous") previous();
        });
      }
    } catch (err) {
      console.warn("[QuranAudio] Native bind error:", err);
    }
  }

  // ── HTML5 Audio Backend (Web / PWA) ───────────────────────────────────────

  function ensureHtmlAudio() {
    if (_htmlAudio) return _htmlAudio;
    _htmlAudio = new Audio();
    _htmlAudio.preload = "auto";
    _htmlAudio.crossOrigin = "anonymous";

    _htmlAudio.addEventListener("timeupdate", function () {
      state.currentTime = _htmlAudio.currentTime || 0;
      if (Number.isFinite(_htmlAudio.duration)) {
        state.duration = _htmlAudio.duration;
      }
      updateMiniPlayerProgressOnly();
      if (state.fullPlayerOpen) {
        updateFullPlayerProgressOnly();
      }
    });

    _htmlAudio.addEventListener("loadedmetadata", function () {
      if (Number.isFinite(_htmlAudio.duration)) {
        state.duration = _htmlAudio.duration;
      }
      applySpeedToHtmlAudio();
      emit();
    });

    _htmlAudio.addEventListener("playing", function () {
      state.status = "playing";
      state.error = null;
      updateWebMediaSession();
      emit();
    });

    _htmlAudio.addEventListener("pause", function () {
      if (state.status === "playing") {
        state.status = "paused";
        updateWebMediaSession();
        emit();
      }
    });

    _htmlAudio.addEventListener("waiting", function () {
      if (state.status === "playing") {
        state.status = "loading";
        emit();
      }
    });

    _htmlAudio.addEventListener("ended", function () {
      handleCurrentTrackEnded();
    });

    _htmlAudio.addEventListener("error", function () {
      state.status = "error";
      state.error = navigator.onLine
        ? "تعذر تشغيل هذه الآية حالياً، حاول مرة أخرى."
        : "لا يوجد اتصال بالإنترنت ولم يتم تنزيل هذه السورة للاستماع دون اتصال.";
      emit();
    });

    return _htmlAudio;
  }

  function applySpeedToHtmlAudio() {
    if (!_htmlAudio) return;
    _htmlAudio.playbackRate = state.speed;
    if ("preservesPitch" in _htmlAudio) _htmlAudio.preservesPitch = true;
    else if ("mozPreservesPitch" in _htmlAudio) _htmlAudio.mozPreservesPitch = true;
    else if ("webkitPreservesPitch" in _htmlAudio) _htmlAudio.webkitPreservesPitch = true;
  }

  function updateWebMediaSession() {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    try {
      var reciter = getActiveReciter();
      var title = getSurahTitle(state.currentSurah) + " — آية " + toArabic(state.currentAyah);
      if (typeof MediaMetadata !== "undefined") {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: title,
          artist: reciter.name,
          album: "ذَكِّرْ — القرآن الكريم",
          artwork: [
            { src: "images/icon-192.png", sizes: "192x192", type: "image/png" },
            { src: "images/icon-512.png", sizes: "512x512", type: "image/png" }
          ]
        });
      }
      navigator.mediaSession.playbackState = state.status === "playing" ? "playing" : "paused";
      navigator.mediaSession.setActionHandler("play", function () { resume(); });
      navigator.mediaSession.setActionHandler("pause", function () { pause(); });
      navigator.mediaSession.setActionHandler("previoustrack", function () { previous(); });
      navigator.mediaSession.setActionHandler("nexttrack", function () { next(); });
      navigator.mediaSession.setActionHandler("stop", function () { stop(); });
    } catch (_) {}
  }

  function revokeActiveBlob() {
    if (_activeBlobUrl && _activeBlobUrl.indexOf("blob:") === 0) {
      try { URL.revokeObjectURL(_activeBlobUrl); } catch (_) {}
    }
    _activeBlobUrl = null;
  }

  // ── Core Verse Playback ───────────────────────────────────────────────────

  async function resolveAudioSource(reciterId, surah, ayah) {
    if (global.TazkeerQuranDownloads && typeof global.TazkeerQuranDownloads.resolveLocalAudioSource === "function") {
      try {
        var localRes = await global.TazkeerQuranDownloads.resolveLocalAudioSource(reciterId, surah, ayah);
        if (localRes && localRes.src) {
          return { src: localRes.src, isOffline: true, isBlob: Boolean(localRes.isBlob), localPath: localRes.localPath || null };
        }
      } catch (_) {}
    }
    return {
      src: getRemoteVerseUrl(reciterId, surah, ayah),
      isOffline: false,
      isBlob: false,
      localPath: null
    };
  }

  function preloadNextVerseInQueue() {
    if (getNativePlugin()) return;
    var nextItem = state.queue[state.queueIndex + 1];
    if (!nextItem) return;
    resolveAudioSource(state.reciterId, nextItem.surah, nextItem.ayah).then(function (resolved) {
      if (!resolved || !resolved.src || resolved.isBlob) return;
      try {
        if (!_preloadAudio) _preloadAudio = new Audio();
        _preloadAudio.preload = "auto";
        _preloadAudio.src = resolved.src;
      } catch (_) {}
    }).catch(function () {});
  }

  async function playQueueItem(index) {
    if (index < 0 || index >= state.queue.length) {
      stop();
      return;
    }

    var token = ++_playToken;
    clearListenRepeatTimer();

    var item = state.queue[index];
    state.queueIndex = index;
    state.currentSurah = item.surah;
    state.currentAyah = item.ayah;
    state.currentKey = item.key;
    state.currentTime = 0;
    state.duration = 0;
    state.status = "loading";
    state.error = null;
    state.miniPlayerDismissed = false;
    savePersistedPrefs();
    emit();

    var reciter = getActiveReciter();
    var resolved = await resolveAudioSource(reciter.id, item.surah, item.ayah);
    if (token !== _playToken) {
      if (resolved.isBlob && resolved.src) {
        try { URL.revokeObjectURL(resolved.src); } catch (_) {}
      }
      return;
    }

    state.isOfflineSource = resolved.isOffline;
    var nativePlugin = getNativePlugin();

    if (nativePlugin && typeof nativePlugin.playVerse === "function") {
      bindNativeListeners();
      try {
        await nativePlugin.playVerse({
          url: resolved.localPath || resolved.src,
          isLocalFile: Boolean(resolved.localPath),
          reciterId: reciter.id,
          reciterName: reciter.name,
          surah: item.surah,
          ayah: item.ayah,
          title: getSurahTitle(item.surah) + " — آية " + toArabic(item.ayah),
          speed: state.speed
        });
        return;
      } catch (err) {
        console.warn("[QuranAudio] Native playVerse failed, falling back to HTML5:", err);
      }
    }

    // HTML5 Audio path
    var audio = ensureHtmlAudio();
    try { audio.pause(); } catch (_) {}
    revokeActiveBlob();
    if (resolved.isBlob) _activeBlobUrl = resolved.src;

    audio.src = resolved.src;
    applySpeedToHtmlAudio();
    try {
      await audio.play();
      if (token === _playToken) {
        preloadNextVerseInQueue();
      }
    } catch (err) {
      if (token !== _playToken) return;
      state.status = "error";
      state.error = err && err.name === "NotAllowedError"
        ? "اضغط على زر التشغيل لبدء التلاوة."
        : (navigator.onLine ? "تعذر تحميل الصوت، تحقق من الاتصال وحاول مجدداً." : "هذه الآية غير محمّلة للاستماع دون اتصال.");
      emit();
    }
  }

  function handleCurrentTrackEnded() {
    var transition = computeNextTransition(state);

    if (transition.action === "stop") {
      state.status = "paused";
      state.currentTime = state.duration;
      state.verseRepeatDone = 0;
      state.passageRepeatDone = 0;
      if (transition.reason === "sleep_timer") {
        clearSleepTimer();
      }
      emit();
      return;
    }

    // "اسمع وكرر" (Listen & Repeat pause window before moving on / repeating)
    if (state.listenRepeatEnabled) {
      startListenRepeatPause(transition);
      return;
    }

    executeTransition(transition);
  }

  function startListenRepeatPause(pendingTransition) {
    clearListenRepeatTimer();
    state.status = "waiting_repeat";
    state._pendingTransition = pendingTransition;

    if (state.listenRepeatMode === "manual") {
      state.listenRepeatRemainingSec = 0;
      emit();
      return;
    }

    var waitSec = Math.max(2, Math.round(state.listenRepeatPauseSec || 5));
    state.listenRepeatRemainingSec = waitSec;
    emit();

    _listenRepeatInterval = setInterval(function () {
      state.listenRepeatRemainingSec = Math.max(0, state.listenRepeatRemainingSec - 1);
      if (state.listenRepeatRemainingSec <= 0) {
        clearListenRepeatTimer();
        var t = state._pendingTransition;
        state._pendingTransition = null;
        if (t) executeTransition(t);
      } else {
        emit();
      }
    }, 1000);
  }

  function continueListenRepeat() {
    if (state.status !== "waiting_repeat") return;
    clearListenRepeatTimer();
    var t = state._pendingTransition;
    state._pendingTransition = null;
    if (t) executeTransition(t);
  }

  function executeTransition(transition) {
    if (transition.action === "repeat_verse") {
      state.verseRepeatDone = transition.verseRepeatDone;
      playQueueItem(state.queueIndex);
    } else if (transition.action === "next_verse") {
      state.verseRepeatDone = 0;
      playQueueItem(transition.nextIndex);
    } else if (transition.action === "repeat_passage") {
      state.verseRepeatDone = 0;
      state.passageRepeatDone = transition.passageRepeatDone;
      playQueueItem(transition.nextIndex);
    }
  }

  // ── Public Playback Controls ──────────────────────────────────────────────

  function playVerse(surah, ayah, opts) {
    var options = opts || {};
    var scope = options.scope || "verse";
    var endAyah = options.endAyah || ayah;
    var queue = buildQueueForScope(scope, surah, ayah, endAyah);
    if (!queue.length) return;
    state.queue = queue;
    state.playScope = scope;
    state.verseRepeatDone = 0;
    state.passageRepeatDone = 0;
    if (options.verseRepeat !== undefined) state.verseRepeat = options.verseRepeat;
    playQueueItem(0);
  }

  function playSurah(surah, startAyah) {
    var queue = buildQueueForScope("surah", surah, 1);
    if (!queue.length) return;
    var startIdx = Math.max(0, Math.min(queue.length - 1, (Number(startAyah) || 1) - 1));
    state.queue = queue;
    state.playScope = "surah";
    state.verseRepeatDone = 0;
    state.passageRepeatDone = 0;
    playQueueItem(startIdx);
  }

  function playRange(surah, startAyah, endAyah, opts) {
    var data = global.TazkeerQuranData;
    if (data) {
      var check = data.validateVerseRange(surah, startAyah, endAyah);
      if (!check.valid) {
        if (typeof global.showNotification === "function") {
          global.showNotification(check.reason, "error");
        }
        return false;
      }
    }
    var queue = buildQueueForScope("range", surah, startAyah, endAyah);
    if (!queue.length) return false;
    state.queue = queue;
    state.playScope = "range";
    state.verseRepeatDone = 0;
    state.passageRepeatDone = 0;
    if (opts && opts.verseRepeat !== undefined) state.verseRepeat = opts.verseRepeat;
    if (opts && opts.passageRepeat !== undefined) state.passageRepeat = opts.passageRepeat;
    playQueueItem(0);
    return true;
  }

  function pause() {
    clearListenRepeatTimer();
    state._pendingTransition = null;
    var nativePlugin = getNativePlugin();
    if (nativePlugin && typeof nativePlugin.pause === "function") {
      nativePlugin.pause().catch(function () {});
    }
    if (_htmlAudio) {
      try { _htmlAudio.pause(); } catch (_) {}
    }
    if (state.status !== "idle") {
      state.status = "paused";
    }
    emit();
  }

  function resume() {
    if (state.status === "waiting_repeat") {
      continueListenRepeat();
      return;
    }
    if (!state.queue.length || state.queueIndex < 0) {
      playSurah(state.currentSurah || 1, state.currentAyah || 1);
      return;
    }
    var nativePlugin = getNativePlugin();
    if (nativePlugin && typeof nativePlugin.play === "function") {
      nativePlugin.play().catch(function () {
        playQueueItem(state.queueIndex);
      });
      return;
    }
    if (_htmlAudio && _htmlAudio.src) {
      _htmlAudio.play().catch(function () {
        playQueueItem(state.queueIndex);
      });
    } else {
      playQueueItem(state.queueIndex);
    }
  }

  function togglePlayPause() {
    if (state.status === "playing" || state.status === "loading") {
      pause();
    } else if (state.status === "waiting_repeat") {
      continueListenRepeat();
    } else {
      resume();
    }
  }

  function stop(dismissMini) {
    _playToken++;
    clearListenRepeatTimer();
    state._pendingTransition = null;
    var nativePlugin = getNativePlugin();
    if (nativePlugin && typeof nativePlugin.stop === "function") {
      nativePlugin.stop().catch(function () {});
    }
    if (_htmlAudio) {
      try {
        _htmlAudio.pause();
        _htmlAudio.currentTime = 0;
      } catch (_) {}
    }
    state.status = "idle";
    state.currentTime = 0;
    state.verseRepeatDone = 0;
    state.passageRepeatDone = 0;
    if (dismissMini) {
      state.miniPlayerDismissed = true;
      state.fullPlayerOpen = false;
    }
    emit();
  }

  function next() {
    if (!state.queue.length) {
      var count = global.TazkeerQuranData ? global.TazkeerQuranData.getAyahCountForSurah(state.currentSurah) : 7;
      if (state.currentAyah < count) {
        playVerse(state.currentSurah, state.currentAyah + 1);
      }
      return;
    }
    if (state.queueIndex + 1 < state.queue.length) {
      state.verseRepeatDone = 0;
      playQueueItem(state.queueIndex + 1);
    }
  }

  function previous() {
    if (state.currentTime > 3) {
      seek(0);
      return;
    }
    if (!state.queue.length) {
      if (state.currentAyah > 1) {
        playVerse(state.currentSurah, state.currentAyah - 1);
      }
      return;
    }
    if (state.queueIndex > 0) {
      state.verseRepeatDone = 0;
      playQueueItem(state.queueIndex - 1);
    } else {
      seek(0);
    }
  }

  function seek(seconds) {
    var target = Math.max(0, Number(seconds) || 0);
    var nativePlugin = getNativePlugin();
    if (nativePlugin && typeof nativePlugin.seek === "function") {
      nativePlugin.seek({ positionSeconds: target }).catch(function () {});
    }
    if (_htmlAudio && Number.isFinite(_htmlAudio.duration)) {
      _htmlAudio.currentTime = Math.min(_htmlAudio.duration, target);
    }
    state.currentTime = target;
    emit();
  }

  function setReciter(reciterId) {
    if (!getReciterById(reciterId)) return false;
    var wasPlaying = state.status === "playing";
    state.reciterId = reciterId;
    savePersistedPrefs();
    if (wasPlaying && state.queue.length && state.queueIndex >= 0) {
      playQueueItem(state.queueIndex);
    } else {
      emit();
    }
    return true;
  }

  function setSpeed(speed) {
    var num = Number(speed);
    if (ALLOWED_SPEEDS.indexOf(num) === -1) return false;
    state.speed = num;
    savePersistedPrefs();
    applySpeedToHtmlAudio();
    var nativePlugin = getNativePlugin();
    if (nativePlugin && typeof nativePlugin.setPlaybackSpeed === "function") {
      nativePlugin.setPlaybackSpeed({ speed: num }).catch(function () {});
    }
    emit();
    return true;
  }

  function setVerseRepeat(count) {
    state.verseRepeat = count === Infinity || count === "inf" ? Infinity : Math.max(1, Number(count) || 1);
    state.verseRepeatDone = 0;
    savePersistedPrefs();
    emit();
  }

  function setPassageRepeat(count) {
    state.passageRepeat = count === Infinity || count === "inf" ? Infinity : Math.max(1, Number(count) || 1);
    state.passageRepeatDone = 0;
    savePersistedPrefs();
    emit();
  }

  function setRepeatSurah(enabled) {
    state.repeatSurah = Boolean(enabled);
    savePersistedPrefs();
    emit();
  }

  function setListenRepeat(opts) {
    if (!opts) return;
    if (typeof opts.enabled === "boolean") state.listenRepeatEnabled = opts.enabled;
    if (opts.mode === "timer" || opts.mode === "manual") state.listenRepeatMode = opts.mode;
    if (opts.pauseSec !== undefined) {
      state.listenRepeatPauseSec = Math.min(15, Math.max(2, Number(opts.pauseSec) || 5));
    }
    if (!state.listenRepeatEnabled && state.status === "waiting_repeat") {
      continueListenRepeat();
    }
    savePersistedPrefs();
    emit();
  }

  // ── Global Mini Player & Full Player Bottom Sheet UI ──────────────────────

  function ensurePlayerContainers() {
    if (typeof document === "undefined" || !document.body) return;
    if (!document.getElementById("quranMiniPlayer")) {
      var mini = document.createElement("div");
      mini.id = "quranMiniPlayer";
      mini.className = "qh-mini-player hidden";
      mini.setAttribute("role", "region");
      mini.setAttribute("aria-label", "مشغل القرآن المصغر");
      document.body.appendChild(mini);
    }
    if (!document.getElementById("quranFullPlayerSheet")) {
      var sheet = document.createElement("div");
      sheet.id = "quranFullPlayerSheet";
      sheet.className = "pt-sheet qh-player-sheet";
      sheet.setAttribute("role", "dialog");
      sheet.setAttribute("aria-modal", "true");
      sheet.setAttribute("aria-label", "مشغل التلاوة الكامل");
      sheet.innerHTML =
        '<div class="pt-sheet__backdrop" onclick="TazkeerQuranAudio.closeFullPlayer()"></div>' +
        '<div class="pt-sheet__panel qh-player-sheet__panel">' +
        '<div class="pt-sheet__handle"></div>' +
        '<div id="quranFullPlayerBody"></div>' +
        "</div>";
      document.body.appendChild(sheet);
    }
  }

  function updateMiniPlayerProgressOnly() {
    var fill = document.getElementById("qhMiniProgressFill");
    if (!fill) return;
    var pct = state.duration > 0 ? Math.min(100, Math.max(0, (state.currentTime / state.duration) * 100)) : 0;
    fill.style.width = pct.toFixed(1) + "%";
  }

  function updateFullPlayerProgressOnly() {
    var range = document.getElementById("qhFullScrubber");
    var curEl = document.getElementById("qhFullCurTime");
    var durEl = document.getElementById("qhFullDurTime");
    if (range && state.duration > 0) {
      range.max = String(Math.ceil(state.duration));
      range.value = String(Math.floor(state.currentTime));
    }
    if (curEl) curEl.textContent = formatTime(state.currentTime);
    if (durEl) durEl.textContent = formatTime(state.duration);
  }

  function renderMiniPlayer() {
    if (typeof document === "undefined") return;
    ensurePlayerContainers();
    var el = document.getElementById("quranMiniPlayer");
    if (!el) return;

    var shouldShow = !state.miniPlayerDismissed && state.status !== "idle";
    el.classList.toggle("hidden", !shouldShow);
    document.body.classList.toggle("qh-has-mini-player", shouldShow);
    if (!shouldShow) return;

    var reciter = getActiveReciter();
    var pct = state.duration > 0 ? Math.min(100, Math.max(0, (state.currentTime / state.duration) * 100)) : 0;
    var isPlaying = state.status === "playing";
    var isLoading = state.status === "loading";
    var isWaiting = state.status === "waiting_repeat";

    var subText = reciter.shortName;
    if (isWaiting) {
      subText = state.listenRepeatMode === "manual"
        ? "اسمع وكرر — اضغط للمتابعة"
        : "كرر الآن (" + toArabic(state.listenRepeatRemainingSec) + " ث)";
    } else if (state.error) {
      subText = state.error;
    } else if (state.isOfflineSource) {
      subText += " • بدون إنترنت";
    }

    el.innerHTML =
      '<div class="qh-mini-progress"><span id="qhMiniProgressFill" style="width:' + pct.toFixed(1) + '%"></span></div>' +
      '<div class="qh-mini-row">' +
        '<button class="qh-mini-info" onclick="TazkeerQuranAudio.openFullPlayer()" aria-label="توسيع المشغل">' +
          '<span class="qh-mini-icon"><i class="fas ' + (isWaiting ? "fa-microphone-lines" : "fa-headphones") + '"></i></span>' +
          '<span class="qh-mini-text">' +
            '<span class="qh-mini-title">' + getSurahTitle(state.currentSurah) + " — آية " + toArabic(state.currentAyah) + "</span>" +
            '<span class="qh-mini-sub">' + subText + "</span>" +
          "</span>" +
        "</button>" +
        '<div class="qh-mini-controls">' +
          (isWaiting
            ? '<button class="qh-mini-btn qh-mini-btn--accent" onclick="TazkeerQuranAudio.continueListenRepeat()" title="الآية التالية"><i class="fas fa-forward-step"></i></button>'
            : '<button class="qh-mini-btn" onclick="TazkeerQuranAudio.previous()" aria-label="السابقة"><i class="fas fa-backward-step"></i></button>' +
              '<button class="qh-mini-btn qh-mini-btn--primary" onclick="TazkeerQuranAudio.togglePlayPause()" aria-label="' + (isPlaying ? "إيقاف مؤقت" : "تشغيل") + '">' +
                '<i class="fas ' + (isLoading ? "fa-spinner fa-spin" : isPlaying ? "fa-pause" : "fa-play") + '"></i>' +
              "</button>" +
              '<button class="qh-mini-btn" onclick="TazkeerQuranAudio.next()" aria-label="التالية"><i class="fas fa-forward-step"></i></button>') +
          '<button class="qh-mini-btn qh-mini-btn--close" onclick="TazkeerQuranAudio.stop(true)" aria-label="إغلاق المشغل"><i class="fas fa-xmark"></i></button>' +
        "</div>" +
      "</div>";
  }

  function openFullPlayer() {
    ensurePlayerContainers();
    state.fullPlayerOpen = true;
    var sheet = document.getElementById("quranFullPlayerSheet");
    if (sheet) sheet.classList.add("is-open");
    document.body.classList.add("modal-open");
    renderFullPlayerSheet();
    if (global.AppRouter && !global.AppRouter.isModalOpen("quranFullPlayer")) {
      global.AppRouter.pushModal("quranFullPlayer", function () {
        closeFullPlayer(false);
      });
    }
  }

  function closeFullPlayer(syncRouter) {
    state.fullPlayerOpen = false;
    var sheet = document.getElementById("quranFullPlayerSheet");
    if (sheet) sheet.classList.remove("is-open");
    if (document.body && (!global.AppRouter || !global.AppRouter.isModalOpen())) {
      document.body.classList.remove("modal-open");
    }
    if (syncRouter !== false && global.AppRouter && global.AppRouter.isModalOpen("quranFullPlayer")) {
      global.AppRouter.closeModal("quranFullPlayer");
    }
  }

  function renderFullPlayerSheet() {
    var body = document.getElementById("quranFullPlayerBody");
    if (!body) return;
    var reciter = getActiveReciter();
    var isPlaying = state.status === "playing";
    var isLoading = state.status === "loading";
    var isWaiting = state.status === "waiting_repeat";
    var verseObj = global.TazkeerQuranData && global.TazkeerQuranData.isLoaded()
      ? global.TazkeerQuranData.getVerse(state.currentSurah, state.currentAyah)
      : null;

    var repeatVal = state.verseRepeat === Infinity ? "inf" : state.verseRepeat;

    body.innerHTML =
      '<div class="qh-fp-head">' +
        '<div>' +
          '<div class="qh-fp-title">' + getSurahTitle(state.currentSurah) + '</div>' +
          '<div class="qh-fp-sub">الآية ' + toArabic(state.currentAyah) + (verseObj ? " • صفحة " + toArabic(verseObj.page) + " • جزء " + toArabic(verseObj.juz) : "") + "</div>" +
        '</div>' +
        '<button class="pt-ksheet-close" onclick="TazkeerQuranAudio.closeFullPlayer()" aria-label="إغلاق"><i class="fas fa-xmark"></i></button>' +
      '</div>' +

      (verseObj ? '<div class="qh-fp-verse-preview">' + verseObj.text + ' <span class="qh-ayah-end">﴿' + toArabic(verseObj.ayah) + '﴾</span></div>' : '') +

      (state.error ? '<div class="qh-alert qh-alert--error"><i class="fas fa-circle-exclamation"></i><span>' + state.error + '</span></div>' : '') +

      (isWaiting
        ? '<div class="qh-listen-banner">' +
            '<div><i class="fas fa-microphone-lines"></i> <strong>دورك في الترديد الآن</strong>' +
            (state.listenRepeatMode === "timer" ? " — متبقي " + toArabic(state.listenRepeatRemainingSec) + " ثانية" : " — اضغط متابعة بعد القراءة") +
            '</div>' +
            '<button class="qh-btn qh-btn--primary" onclick="TazkeerQuranAudio.continueListenRepeat()">متابعة</button>' +
          '</div>'
        : '') +

      '<div class="qh-fp-scrubber-wrap">' +
        '<input id="qhFullScrubber" type="range" min="0" max="' + Math.max(1, Math.ceil(state.duration)) + '" value="' + Math.floor(state.currentTime) + '" oninput="TazkeerQuranAudio.seek(this.value)" />' +
        '<div class="qh-fp-times"><span id="qhFullCurTime">' + formatTime(state.currentTime) + '</span><span>' + (state.isOfflineSource ? "تشغيل محلي بدون إنترنت" : "بث مباشر") + '</span><span id="qhFullDurTime">' + formatTime(state.duration) + '</span></div>' +
      '</div>' +

      '<div class="qh-fp-transport">' +
        '<button class="qh-fp-tbtn' + (state.repeatSurah ? ' is-active' : '') + '" onclick="TazkeerQuranAudio.setRepeatSurah(' + (!state.repeatSurah) + ')" title="تكرار السورة"><i class="fas fa-repeat"></i></button>' +
        '<button class="qh-fp-tbtn" onclick="TazkeerQuranAudio.previous()" aria-label="الآية السابقة"><i class="fas fa-backward-step"></i></button>' +
        '<button class="qh-fp-play" onclick="TazkeerQuranAudio.togglePlayPause()" aria-label="' + (isPlaying ? "إيقاف مؤقت" : "تشغيل") + '">' +
          '<i class="fas ' + (isLoading ? "fa-spinner fa-spin" : isPlaying ? "fa-pause" : "fa-play") + '"></i>' +
        '</button>' +
        '<button class="qh-fp-tbtn" onclick="TazkeerQuranAudio.next()" aria-label="الآية التالية"><i class="fas fa-forward-step"></i></button>' +
        '<button class="qh-fp-tbtn" onclick="TazkeerQuranAudio.stop(true)" title="إيقاف كامل"><i class="fas fa-stop"></i></button>' +
      '</div>' +

      '<div class="qh-fp-section">' +
        '<label class="qh-fp-label">القارئ</label>' +
        '<select class="qh-select" onchange="TazkeerQuranAudio.setReciter(this.value)">' +
          RECITERS.map(function (r) {
            return '<option value="' + r.id + '"' + (r.id === reciter.id ? " selected" : "") + '>' + r.name + " (" + r.style + ")</option>";
          }).join("") +
        '</select>' +
      '</div>' +

      '<div class="qh-fp-grid-2">' +
        '<div class="qh-fp-section">' +
          '<label class="qh-fp-label">السرعة</label>' +
          '<div class="qh-chip-row">' +
            ALLOWED_SPEEDS.map(function (sp) {
              return '<button class="qh-chip' + (state.speed === sp ? " is-active" : "") + '" onclick="TazkeerQuranAudio.setSpeed(' + sp + ')">' + sp + 'x</button>';
            }).join("") +
          '</div>' +
        '</div>' +
        '<div class="qh-fp-section">' +
          '<label class="qh-fp-label">تكرار الآية</label>' +
          '<div class="qh-chip-row">' +
            [1, 3, 5, 10, "inf"].map(function (val) {
              var lbl = val === "inf" ? "∞" : toArabic(val);
              var arg = val === "inf" ? "'inf'" : val;
              return '<button class="qh-chip' + (repeatVal === val ? " is-active" : "") + '" onclick="TazkeerQuranAudio.setVerseRepeat(' + arg + ')">' + lbl + '</button>';
            }).join("") +
          '</div>' +
        '</div>' +
      '</div>' +

      '<div class="qh-fp-section">' +
        '<label class="qh-fp-label">مؤقت النوم' + (state.sleepTimerMode === "minutes" ? " (متبقي " + formatTime(state.sleepTimerRemainingSec) + ")" : state.sleepTimerMode === "end_of_surah" ? " (نهاية السورة)" : "") + '</label>' +
        '<div class="qh-chip-row">' +
          [
            { v: "off", l: "إيقاف" },
            { v: 10, l: "١٠ د" },
            { v: 15, l: "١٥ د" },
            { v: 30, l: "٣٠ د" },
            { v: 60, l: "٦٠ د" },
            { v: "end_of_surah", l: "نهاية السورة" }
          ].map(function (opt) {
            var active = (opt.v === "off" && state.sleepTimerMode === "off") ||
              (opt.v === "end_of_surah" && state.sleepTimerMode === "end_of_surah") ||
              (typeof opt.v === "number" && state.sleepTimerMode === "minutes" && Math.ceil(state.sleepTimerRemainingSec / 60) === opt.v);
            var arg = typeof opt.v === "string" ? "'" + opt.v + "'" : opt.v;
            return '<button class="qh-chip' + (active ? " is-active" : "") + '" onclick="TazkeerQuranAudio.setSleepTimer(' + arg + ')">' + opt.l + '</button>';
          }).join("") +
        '</div>' +
      '</div>';
  }

  var api = {
    AUDIO_STATE_KEY: AUDIO_STATE_KEY,
    ALLOWED_SPEEDS: ALLOWED_SPEEDS,
    RECITERS: RECITERS,

    getReciterById: getReciterById,
    getActiveReciter: getActiveReciter,
    getRemoteVerseUrl: getRemoteVerseUrl,
    buildQueueForScope: buildQueueForScope,
    computeNextTransition: computeNextTransition,

    getState: getSnapshot,
    subscribe: subscribe,

    playVerse: playVerse,
    playSurah: playSurah,
    playRange: playRange,
    pause: pause,
    resume: resume,
    togglePlayPause: togglePlayPause,
    stop: stop,
    next: next,
    previous: previous,
    seek: seek,

    setReciter: setReciter,
    setSpeed: setSpeed,
    setVerseRepeat: setVerseRepeat,
    setPassageRepeat: setPassageRepeat,
    setRepeatSurah: setRepeatSurah,
    setListenRepeat: setListenRepeat,
    continueListenRepeat: continueListenRepeat,
    setSleepTimer: setSleepTimer,

    openFullPlayer: openFullPlayer,
    closeFullPlayer: closeFullPlayer,
    renderMiniPlayer: renderMiniPlayer
  };

  global.TazkeerQuranAudio = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
