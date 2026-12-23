/**
 * ============================================================================
 * Tazkeer — Offline Quran Audio Download Manager & Audio Library UI
 * ============================================================================
 * - Isolated storage namespace (`tazkeer-quran-audio-v1` CacheStorage on Web,
 *   `filesDir/quran-audio/{reciterId}/` on Android via QuranAudioPlugin).
 *   NEVER modifies `tazkeer-quran-pages-v1` or `quran-pages`.
 * - Supports downloading a single Surah, complete Juz, or complete Quran per reciter.
 * - Pre-download info sheet: reciter, style, bitrate, honest approximate size
 *   estimate, available device storage, network state, Wi-Fi-only preference.
 * - Pause, resume, cancel, retry failed, and clean delete per Surah or reciter.
 */
(function (global) {
  "use strict";

  var AUDIO_CACHE_NAME = "tazkeer-quran-audio-v1";
  var DOWNLOAD_PREFS_KEY = "tazkeer_quran_dl_prefs_v1";
  var WEB_CONCURRENCY = 3;
  var WEB_MAX_RETRIES = 3;
  var MIN_VALID_BYTES = 512;
  var MIN_FREE_WEB_BYTES = 35 * 1024 * 1024; // 35 MB safety margin

  var _prefs = loadPrefs();
  var _indexByReciter = {}; // reciterId -> { "001001.mp3": byteSize }
  var _listeners = new Set();
  var _nativeListenerBound = false;
  var _storageInfo = { availableBytes: null, totalBytes: null, usedAudioBytes: 0, isWifi: null, isOnline: true };

  var _job = {
    jobId: "",
    reciterId: "",
    scopeLabel: "",
    status: "idle", // idle | downloading | paused | completed | error | cancelled
    total: 0,
    completed: 0,
    failed: 0,
    error: "",
    _pending: [],
    _failedItems: [],
    _pauseFlag: false,
    _cancelFlag: false
  };

  var _uiState = {
    selectedReciterId: null,
    scopeType: "surah", // "surah" | "juz" | "full"
    scopeValue: 1,
    surahFilter: ""
  };

  function loadPrefs() {
    var fallback = { wifiOnly: true };
    try {
      var parsed = global.SafeStorage
        ? global.SafeStorage.getJSON(DOWNLOAD_PREFS_KEY)
        : (typeof localStorage !== "undefined" ? JSON.parse(localStorage.getItem(DOWNLOAD_PREFS_KEY) || "null") : null);
      if (parsed && typeof parsed === "object") return Object.assign({}, fallback, parsed);
    } catch (_) {}
    return fallback;
  }

  function savePrefs() {
    try {
      if (global.SafeStorage) global.SafeStorage.setJSON(DOWNLOAD_PREFS_KEY, _prefs);
      else if (typeof localStorage !== "undefined") localStorage.setItem(DOWNLOAD_PREFS_KEY, JSON.stringify(_prefs));
    } catch (_) {}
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

  function toArabic(num) {
    return global.TazkeerQuranData ? global.TazkeerQuranData.toArabicDigits(num) : String(num);
  }

  function formatBytes(bytes) {
    var b = Number(bytes) || 0;
    if (b <= 0) return "٠ م.ب";
    if (b >= 1024 * 1024 * 1024) {
      return toArabic((b / (1024 * 1024 * 1024)).toFixed(2)) + " ج.ب";
    }
    if (b >= 1024 * 1024) {
      return toArabic((b / (1024 * 1024)).toFixed(1)) + " م.ب";
    }
    return toArabic(Math.max(1, Math.round(b / 1024))) + " ك.ب";
  }

  function emit() {
    var snap = getJobState();
    _listeners.forEach(function (fn) {
      try { fn(snap); } catch (_) {}
    });
    var container = document.getElementById("qhAudioLibraryHost");
    if (container && container.offsetParent !== null) {
      renderAudioLibraryView(container);
    }
  }

  function subscribe(fn) {
    if (typeof fn === "function") {
      _listeners.add(fn);
      return function () { _listeners.delete(fn); };
    }
    return function () {};
  }

  function getJobState() {
    return {
      jobId: _job.jobId,
      reciterId: _job.reciterId,
      scopeLabel: _job.scopeLabel,
      status: _job.status,
      total: _job.total,
      completed: _job.completed,
      failed: _job.failed,
      error: _job.error,
      percent: _job.total > 0 ? Math.min(100, Math.round((_job.completed / _job.total) * 100)) : 0
    };
  }

  // ── Scope & Estimate Pure Helpers (Unit-Testable) ─────────────────────────

  function buildDownloadItems(reciterId, scopeType, scopeValue) {
    var data = global.TazkeerQuranData;
    var audio = global.TazkeerQuranAudio;
    if (!data || !audio) return [];
    var reciter = audio.getReciterById(reciterId);
    if (!reciter) return [];

    var verses = [];
    if (scopeType === "surah") {
      var sNum = Number(scopeValue) || 1;
      var count = data.getAyahCountForSurah(sNum);
      for (var a = 1; a <= count; a++) {
        verses.push({ surah: sNum, ayah: a });
      }
    } else if (scopeType === "juz") {
      var juzNum = Math.max(1, Math.min(30, Number(scopeValue) || 1));
      if (data.isLoaded()) {
        verses = data.getVersesByJuz(juzNum);
      } else {
        // Fallback using JUZ_BOUNDARIES if dataset isn't loaded yet
        var bStart = data.JUZ_BOUNDARIES[juzNum - 1];
        var bNext = data.JUZ_BOUNDARIES[juzNum] || null;
        if (bStart) {
          var endS = bNext ? bNext.surah : 114;
          var endA = bNext ? bNext.ayah - 1 : data.getAyahCountForSurah(114);
          for (var s = bStart.surah; s <= endS; s++) {
            var aStart = s === bStart.surah ? bStart.ayah : 1;
            var aEnd = s === endS ? (endA > 0 ? endA : 0) : data.getAyahCountForSurah(s);
            for (var ay = aStart; ay <= aEnd; ay++) {
              verses.push({ surah: s, ayah: ay });
            }
          }
        }
      }
    } else if (scopeType === "full") {
      for (var sn = 1; sn <= data.TOTAL_SURAHS; sn++) {
        var c = data.getAyahCountForSurah(sn);
        for (var an = 1; an <= c; an++) {
          verses.push({ surah: sn, ayah: an });
        }
      }
    }

    var items = [];
    for (var i = 0; i < verses.length; i++) {
      var v = verses[i];
      var fileName = data.formatAudioFileName(v.surah, v.ayah);
      items.push({
        surah: v.surah,
        ayah: v.ayah,
        fileName: fileName,
        url: reciter.baseUrl + "/" + fileName
      });
    }
    return items;
  }

  function estimateDownloadSizeBytes(reciterId, itemCount) {
    var audio = global.TazkeerQuranAudio;
    var reciter = audio ? audio.getReciterById(reciterId) : null;
    var perAyah = reciter ? reciter.approxBytesPerAyah : 195000;
    return Math.max(0, Number(itemCount) || 0) * perAyah;
  }

  // ── Index & Storage Info ──────────────────────────────────────────────────

  async function syncReciterIndex(reciterId) {
    var plugin = getNativePlugin();
    if (plugin && typeof plugin.getReciterDownloadIndex === "function") {
      try {
        var res = await plugin.getReciterDownloadIndex({ reciterId: reciterId });
        _indexByReciter[reciterId] = (res && res.files) || {};
        return _indexByReciter[reciterId];
      } catch (_) {}
    }

    if (global.TazkeerQuranData && typeof global.TazkeerQuranData.getDownloadIndex === "function") {
      var rec = await global.TazkeerQuranData.getDownloadIndex(reciterId);
      _indexByReciter[reciterId] = (rec && rec.files) || {};
      return _indexByReciter[reciterId];
    }
    _indexByReciter[reciterId] = _indexByReciter[reciterId] || {};
    return _indexByReciter[reciterId];
  }

  async function syncAllReciters() {
    var audio = global.TazkeerQuranAudio;
    if (!audio) return;
    await Promise.all(audio.RECITERS.map(function (r) { return syncReciterIndex(r.id); }));
    await refreshStorageInfo();
  }

  async function refreshStorageInfo() {
    var plugin = getNativePlugin();
    if (plugin && typeof plugin.getStorageInfo === "function") {
      try {
        var info = await plugin.getStorageInfo();
        _storageInfo = Object.assign(_storageInfo, info || {});
        return _storageInfo;
      } catch (_) {}
    }

    var usedAudio = 0;
    Object.keys(_indexByReciter).forEach(function (rid) {
      var files = _indexByReciter[rid] || {};
      Object.keys(files).forEach(function (k) { usedAudio += Number(files[k]) || 0; });
    });

    var availableBytes = null;
    var totalBytes = null;
    if (typeof navigator !== "undefined" && navigator.storage && typeof navigator.storage.estimate === "function") {
      try {
        var est = await navigator.storage.estimate();
        if (est && typeof est.quota === "number") {
          totalBytes = est.quota;
          availableBytes = Math.max(0, est.quota - (est.usage || 0));
        }
      } catch (_) {}
    }

    var conn = typeof navigator !== "undefined" ? (navigator.connection || navigator.mozConnection || navigator.webkitConnection) : null;
    var isWifi = conn && conn.type ? conn.type === "wifi" : null;

    _storageInfo = {
      availableBytes: availableBytes,
      totalBytes: totalBytes,
      usedAudioBytes: usedAudio,
      isWifi: isWifi,
      isOnline: typeof navigator !== "undefined" ? navigator.onLine !== false : true
    };
    return _storageInfo;
  }

  function getReciterStats(reciterId) {
    var files = _indexByReciter[reciterId] || {};
    var keys = Object.keys(files);
    var totalBytes = 0;
    for (var i = 0; i < keys.length; i++) {
      totalBytes += Number(files[keys[i]]) || 0;
    }
    return {
      ayahCount: keys.length,
      totalBytes: totalBytes,
      isCompleteQuran: keys.length >= 6236
    };
  }

  function getSurahDownloadStatus(reciterId, surahNumber) {
    var data = global.TazkeerQuranData;
    var total = data ? data.getAyahCountForSurah(surahNumber) : 0;
    var files = _indexByReciter[reciterId] || {};
    var prefix = String(surahNumber).padStart(3, "0");
    var downloaded = 0;
    var keys = Object.keys(files);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].indexOf(prefix) === 0) downloaded++;
    }
    return {
      downloaded: downloaded,
      total: total,
      complete: total > 0 && downloaded >= total,
      partial: downloaded > 0 && downloaded < total
    };
  }

  // ── Offline-First Resolver for Audio Engine ───────────────────────────────

  async function resolveLocalAudioSource(reciterId, surah, ayah) {
    var data = global.TazkeerQuranData;
    var audio = global.TazkeerQuranAudio;
    if (!data || !audio) return null;
    var fileName = data.formatAudioFileName(surah, ayah);

    var plugin = getNativePlugin();
    if (plugin && typeof plugin.checkLocalFile === "function") {
      try {
        var check = await plugin.checkLocalFile({ reciterId: reciterId, fileName: fileName });
        if (check && check.exists && check.path) {
          return { src: check.path, localPath: check.path, isBlob: false };
        }
      } catch (_) {}
    }

    if (typeof caches !== "undefined") {
      try {
        var url = audio.getRemoteVerseUrl(reciterId, surah, ayah);
        var cache = await caches.open(AUDIO_CACHE_NAME);
        var match = await cache.match(url);
        if (match) {
          var blob = await match.blob();
          if (blob && blob.size > MIN_VALID_BYTES) {
            return { src: URL.createObjectURL(blob), localPath: null, isBlob: true };
          }
        }
      } catch (_) {}
    }
    return null;
  }

  // ── Download Execution (Native Android + Web CacheStorage) ────────────────

  function bindNativeDownloadEvents() {
    var plugin = getNativePlugin();
    if (!plugin || _nativeListenerBound || typeof plugin.addListener !== "function") return;
    _nativeListenerBound = true;
    plugin.addListener("downloadProgress", function (ev) {
      if (!ev) return;
      _job.jobId = ev.jobId || _job.jobId;
      _job.reciterId = ev.reciterId || _job.reciterId;
      _job.status = ev.status || _job.status;
      _job.total = Number(ev.total) || 0;
      _job.completed = Number(ev.completed) || 0;
      _job.failed = Number(ev.failed) || 0;
      _job.error = ev.error || "";
      if (_job.status === "completed" || _job.status === "paused" || _job.status === "cancelled") {
        syncReciterIndex(_job.reciterId).then(refreshStorageInfo).then(emit);
      } else {
        emit();
      }
    });
  }

  async function startDownload(reciterId, scopeType, scopeValue, scopeLabel) {
    if (_job.status === "downloading") {
      if (typeof global.showNotification === "function") {
        global.showNotification("يوجد تحميل جارٍ بالفعل؛ يمكنك إيقافه أو متابعته أولاً.");
      }
      return false;
    }

    var items = buildDownloadItems(reciterId, scopeType, scopeValue);
    if (!items.length) return false;

    await refreshStorageInfo();
    if (_storageInfo.isOnline === false) {
      if (typeof global.showNotification === "function") {
        global.showNotification("لا يوجد اتصال بالإنترنت لبدء التحميل.", "error");
      }
      return false;
    }

    if (_prefs.wifiOnly && _storageInfo.isWifi === false) {
      if (typeof global.showNotification === "function") {
        global.showNotification("خيار التحميل عبر Wi-Fi فقط مفعّل. اتصل بشبكة Wi-Fi أو عطّل الخيار.", "error");
      }
      return false;
    }

    var estimatedBytes = estimateDownloadSizeBytes(reciterId, items.length);
    if (_storageInfo.availableBytes !== null && _storageInfo.availableBytes < Math.min(estimatedBytes, MIN_FREE_WEB_BYTES)) {
      if (typeof global.showNotification === "function") {
        global.showNotification("المساحة التخزينية المتاحة غير كافية لإكمال هذا التحميل.", "error");
      }
      return false;
    }

    var jobId = "dl_" + Date.now();
    _job.jobId = jobId;
    _job.reciterId = reciterId;
    _job.scopeLabel = scopeLabel || (scopeType === "full" ? "القرآن الكريم كاملاً" : scopeType === "juz" ? "الجزء " + toArabic(scopeValue) : "سورة رقم " + toArabic(scopeValue));
    _job.total = items.length;
    _job.completed = 0;
    _job.failed = 0;
    _job.error = "";
    _job._pauseFlag = false;
    _job._cancelFlag = false;

    var plugin = getNativePlugin();
    if (plugin && typeof plugin.startDownload === "function") {
      bindNativeDownloadEvents();
      _job.status = "downloading";
      emit();
      try {
        await plugin.startDownload({
          jobId: jobId,
          reciterId: reciterId,
          wifiOnly: Boolean(_prefs.wifiOnly),
          items: items.map(function (it) { return { fileName: it.fileName, url: it.url }; })
        });
        return true;
      } catch (err) {
        _job.status = "error";
        _job.error = "تعذر بدء التحميل عبر النظام.";
        emit();
        return false;
      }
    }

    // Browser / PWA CacheStorage streaming download with bounded concurrency
    return startWebDownload(reciterId, items);
  }

  async function startWebDownload(reciterId, items) {
    if (typeof caches === "undefined") {
      _job.status = "error";
      _job.error = "التخزين المحلي للصوت غير مدعوم في هذا المتصفح.";
      emit();
      return false;
    }

    var cache = await caches.open(AUDIO_CACHE_NAME);
    var existingMap = Object.assign({}, await syncReciterIndex(reciterId));
    var pending = [];
    var alreadyDone = 0;

    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (existingMap[it.fileName]) {
        alreadyDone++;
      } else {
        var match = await cache.match(it.url);
        if (match) {
          var b = await match.blob();
          existingMap[it.fileName] = b ? b.size : MIN_VALID_BYTES;
          alreadyDone++;
        } else {
          pending.push(it);
        }
      }
    }

    _indexByReciter[reciterId] = existingMap;
    if (global.TazkeerQuranData) {
      await global.TazkeerQuranData.saveDownloadIndex(reciterId, existingMap);
    }

    _job.completed = alreadyDone;
    _job._pending = pending;
    _job._failedItems = [];

    if (!pending.length) {
      _job.status = "completed";
      emit();
      if (typeof global.showNotification === "function") {
        global.showNotification("التلاوة المختارة محفوظة بالكامل مسبقاً ✅");
      }
      return true;
    }

    _job.status = "downloading";
    emit();
    runWebDownloadWorkers(reciterId, cache);
    return true;
  }

  async function runWebDownloadWorkers(reciterId, cache) {
    var filesMap = _indexByReciter[reciterId] || {};
    var lastSave = Date.now();

    async function worker() {
      while (!_job._pauseFlag && !_job._cancelFlag && _job._pending.length > 0) {
        var item = _job._pending.shift();
        if (!item) break;

        var savedSize = -1;
        for (var attempt = 0; attempt < WEB_MAX_RETRIES; attempt++) {
          if (_job._pauseFlag || _job._cancelFlag) {
            _job._pending.unshift(item);
            return;
          }
          try {
            var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
            var timer = controller ? setTimeout(function () { controller.abort(); }, 20000) : null;
            var resp = await fetch(item.url, controller ? { signal: controller.signal } : undefined);
            if (timer) clearTimeout(timer);
            if (!resp || !resp.ok) throw new Error("HTTP " + (resp ? resp.status : "ERR"));
            var blob = await resp.blob();
            if (!blob || blob.size <= MIN_VALID_BYTES) throw new Error("Truncated audio");
            await cache.put(item.url, new Response(blob, {
              status: 200,
              headers: { "Content-Type": blob.type || "audio/mpeg" }
            }));
            savedSize = blob.size;
            break;
          } catch (err) {
            if (err && err.name === "QuotaExceededError") {
              _job._pending.unshift(item);
              _job._pauseFlag = true;
              _job.status = "error";
              _job.error = "امتلأت مساحة التخزين المتاحة للمتصفح.";
              emit();
              return;
            }
            if (attempt < WEB_MAX_RETRIES - 1) {
              await new Promise(function (r) { setTimeout(r, 700 * (attempt + 1)); });
            }
          }
        }

        if (savedSize > MIN_VALID_BYTES) {
          filesMap[item.fileName] = savedSize;
          _job.completed++;
          if (Date.now() - lastSave > 1500 && global.TazkeerQuranData) {
            lastSave = Date.now();
            global.TazkeerQuranData.saveDownloadIndex(reciterId, filesMap);
          }
          emit();
        } else if (!_job._pauseFlag && !_job._cancelFlag) {
          _job._failedItems.push(item);
          _job.failed = _job._failedItems.length;
          emit();
        }
      }
    }

    var workers = [];
    for (var w = 0; w < WEB_CONCURRENCY; w++) workers.push(worker());
    await Promise.all(workers);

    _indexByReciter[reciterId] = filesMap;
    if (global.TazkeerQuranData) {
      await global.TazkeerQuranData.saveDownloadIndex(reciterId, filesMap);
    }

    if (_job._cancelFlag) {
      _job.status = "cancelled";
    } else if (_job._pauseFlag && _job.status === "downloading") {
      _job.status = "paused";
    } else if (_job.status === "downloading") {
      if (_job._failedItems.length === 0 && _job._pending.length === 0) {
        _job.status = "completed";
        if (typeof global.showNotification === "function") {
          global.showNotification("اكتمل تنزيل التلاوة للاستماع دون اتصال 🎉");
        }
      } else {
        _job.status = "paused";
        _job.error = "تعذر تنزيل " + toArabic(_job._failedItems.length) + " ملفات؛ يمكنك إعادة المحاولة.";
      }
    }

    await refreshStorageInfo();
    emit();
  }

  async function pauseDownload() {
    var plugin = getNativePlugin();
    if (plugin && typeof plugin.pauseDownload === "function") {
      await plugin.pauseDownload().catch(function () {});
    }
    _job._pauseFlag = true;
    if (_job.status === "downloading") _job.status = "paused";
    emit();
  }

  async function resumeDownload() {
    var plugin = getNativePlugin();
    if (plugin && typeof plugin.resumeDownload === "function") {
      await plugin.resumeDownload().catch(function () {});
      return;
    }
    if (_job.status !== "paused" && _job.status !== "error") return;
    if (!_job._pending.length && _job._failedItems.length) {
      _job._pending = _job._failedItems.slice();
      _job._failedItems = [];
      _job.failed = 0;
    }
    if (!_job._pending.length) return;
    _job._pauseFlag = false;
    _job._cancelFlag = false;
    _job.error = "";
    _job.status = "downloading";
    emit();
    var cache = await caches.open(AUDIO_CACHE_NAME);
    runWebDownloadWorkers(_job.reciterId, cache);
  }

  async function cancelDownload() {
    var plugin = getNativePlugin();
    if (plugin && typeof plugin.cancelDownload === "function") {
      await plugin.cancelDownload().catch(function () {});
    }
    _job._cancelFlag = true;
    _job._pauseFlag = false;
    _job._pending = [];
    _job._failedItems = [];
    _job.failed = 0;
    _job.status = "cancelled";
    emit();
  }

  async function retryFailed() {
    var plugin = getNativePlugin();
    if (plugin && typeof plugin.retryFailed === "function") {
      await plugin.retryFailed().catch(function () {});
      return;
    }
    if (!_job._failedItems.length) return;
    _job._pending = _job._failedItems.slice();
    _job._failedItems = [];
    _job.failed = 0;
    _job._pauseFlag = false;
    _job._cancelFlag = false;
    _job.error = "";
    _job.status = "downloading";
    emit();
    var cache = await caches.open(AUDIO_CACHE_NAME);
    runWebDownloadWorkers(_job.reciterId, cache);
  }

  async function deleteReciterDownloads(reciterId) {
    var audio = global.TazkeerQuranAudio;
    var reciter = audio ? audio.getReciterById(reciterId) : null;
    if (!reciter) return false;

    if (global.AppDialog && typeof global.AppDialog.confirm === "function") {
      var ok = await global.AppDialog.confirm({
        title: "حذف تلاوات القارئ",
        message: "هل تريد حذف جميع الملفات الصوتية المحفوظة للقارئ " + reciter.name + "؟ لن يتأثر المصحف المصوّر أو تقدمك في الحفظ.",
        confirmText: "حذف التلاوات",
        cancelText: "إلغاء",
        danger: true
      });
      if (!ok) return false;
    }

    if (_job.reciterId === reciterId && _job.status === "downloading") {
      await cancelDownload();
    }

    var plugin = getNativePlugin();
    if (plugin && typeof plugin.deleteReciterDownloads === "function") {
      await plugin.deleteReciterDownloads({ reciterId: reciterId }).catch(function () {});
    }

    if (typeof caches !== "undefined") {
      try {
        var cache = await caches.open(AUDIO_CACHE_NAME);
        var keys = await cache.keys();
        for (var i = 0; i < keys.length; i++) {
          if (keys[i].url.indexOf(reciter.baseUrl) === 0) {
            await cache.delete(keys[i]);
          }
        }
      } catch (_) {}
    }

    _indexByReciter[reciterId] = {};
    if (global.TazkeerQuranData) {
      await global.TazkeerQuranData.clearDownloadIndex(reciterId);
    }
    await refreshStorageInfo();
    emit();
    if (typeof global.showNotification === "function") {
      global.showNotification("تم حذف تلاوات " + reciter.shortName + " وإفراغ المساحة.");
    }
    return true;
  }

  async function deleteSurahDownloads(reciterId, surahNumber) {
    var audio = global.TazkeerQuranAudio;
    var data = global.TazkeerQuranData;
    var reciter = audio ? audio.getReciterById(reciterId) : null;
    if (!reciter || !data) return false;

    var plugin = getNativePlugin();
    if (plugin && typeof plugin.deleteSurahDownloads === "function") {
      await plugin.deleteSurahDownloads({ reciterId: reciterId, surah: surahNumber }).catch(function () {});
    }

    var prefix = String(surahNumber).padStart(3, "0");
    if (typeof caches !== "undefined") {
      try {
        var cache = await caches.open(AUDIO_CACHE_NAME);
        var count = data.getAyahCountForSurah(surahNumber);
        for (var a = 1; a <= count; a++) {
          await cache.delete(audio.getRemoteVerseUrl(reciterId, surahNumber, a));
        }
      } catch (_) {}
    }

    var filesMap = Object.assign({}, _indexByReciter[reciterId] || {});
    Object.keys(filesMap).forEach(function (k) {
      if (k.indexOf(prefix) === 0) delete filesMap[k];
    });
    _indexByReciter[reciterId] = filesMap;
    await data.saveDownloadIndex(reciterId, filesMap);
    await refreshStorageInfo();
    emit();
    return true;
  }

  function setWifiOnly(enabled) {
    _prefs.wifiOnly = Boolean(enabled);
    savePrefs();
    emit();
  }

  // ── Audio Library & Download Manager UI ───────────────────────────────────

  function selectReciterForLibrary(reciterId) {
    _uiState.selectedReciterId = reciterId;
    if (global.TazkeerQuranAudio) {
      global.TazkeerQuranAudio.setReciter(reciterId);
    }
    syncReciterIndex(reciterId).then(emit);
  }

  function setScopeType(scopeType) {
    _uiState.scopeType = scopeType;
    _uiState.scopeValue = 1;
    emit();
  }

  function setScopeValue(val) {
    _uiState.scopeValue = Number(val) || 1;
    emit();
  }

  function setSurahFilter(q) {
    _uiState.surahFilter = q || "";
    var listEl = document.getElementById("qhAudioSurahList");
    if (listEl) {
      listEl.innerHTML = renderSurahAudioListHtml(_uiState.selectedReciterId || global.TazkeerQuranAudio.getActiveReciter().id);
    }
  }

  async function confirmAndStartSelectedDownload() {
    var audio = global.TazkeerQuranAudio;
    var data = global.TazkeerQuranData;
    if (!audio || !data) return;
    var reciterId = _uiState.selectedReciterId || audio.getActiveReciter().id;
    var reciter = audio.getReciterById(reciterId);
    var items = buildDownloadItems(reciterId, _uiState.scopeType, _uiState.scopeValue);
    var estBytes = estimateDownloadSizeBytes(reciterId, items.length);

    var scopeLabel = _uiState.scopeType === "full"
      ? "القرآن الكريم كاملاً (٦٢٣٦ آية)"
      : _uiState.scopeType === "juz"
        ? "الجزء " + toArabic(_uiState.scopeValue)
        : "سورة " + ((data.getSurah(_uiState.scopeValue) || {}).name || toArabic(_uiState.scopeValue));

    if (_uiState.scopeType === "full" && global.AppDialog && typeof global.AppDialog.confirm === "function") {
      var ok = await global.AppDialog.confirm({
        title: "تنزيل القرآن الكريم كاملاً",
        message:
          "القارئ: " + reciter.name + " (" + reciter.bitrateKbps + " kbps)\n" +
          "النطاق: " + scopeLabel + "\n" +
          "الحجم التقديري: قرابة " + formatBytes(estBytes) + " (تقدير تقريبي يختلف حسب طول التلاوة)\n" +
          (_storageInfo.availableBytes !== null ? "المساحة المتاحة: " + formatBytes(_storageInfo.availableBytes) + "\n" : "") +
          "يمكنك إيقاف التنزيل مؤقتاً واستئنافه في أي وقت.",
        confirmText: "بدء التنزيل",
        cancelText: "إلغاء"
      });
      if (!ok) return;
    }

    startDownload(reciterId, _uiState.scopeType, _uiState.scopeValue, scopeLabel);
  }

  function renderSurahAudioListHtml(reciterId) {
    var data = global.TazkeerQuranData;
    var audio = global.TazkeerQuranAudio;
    if (!data || !audio) return "";
    var normQ = data.normalizeSearchArabic(_uiState.surahFilter || "");
    var surahs = data.isLoaded() ? data.getAllSurahs() : [];
    var audioSnap = audio.getState();

    var html = "";
    for (var i = 0; i < surahs.length; i++) {
      var s = surahs[i];
      if (normQ) {
        var normName = data.normalizeSearchArabic(s.name);
        if (normName.indexOf(normQ) === -1 && String(s.number).indexOf(normQ) === -1) continue;
      }
      var st = getSurahDownloadStatus(reciterId, s.number);
      var isThisPlaying = audioSnap.currentSurah === s.number && audioSnap.status === "playing";

      html +=
        '<div class="qh-audio-surah-row' + (isThisPlaying ? " is-playing" : "") + '">' +
          '<button class="qh-audio-surah-play" onclick="TazkeerQuranAudio.playSurah(' + s.number + ', 1)" aria-label="تشغيل سورة ' + s.name + '">' +
            '<i class="fas ' + (isThisPlaying ? "fa-volume-high" : "fa-play") + '"></i>' +
          "</button>" +
          '<div class="qh-audio-surah-info" onclick="TazkeerQuranAudio.playSurah(' + s.number + ', 1)">' +
            '<div class="qh-audio-surah-name">' + toArabic(s.number) + ". سورة " + s.name + "</div>" +
            '<div class="qh-audio-surah-meta">' + toArabic(s.ayahCount) + " آية • " +
              (st.complete
                ? '<span class="qh-badge qh-badge--ok"><i class="fas fa-check-circle"></i> محفوظة دون اتصال</span>'
                : st.partial
                  ? '<span class="qh-badge qh-badge--warn">' + toArabic(st.downloaded) + "/" + toArabic(st.total) + " آية</span>"
                  : "بث مباشر") +
            "</div>" +
          "</div>" +
          '<div class="qh-audio-surah-actions">' +
            (st.complete
              ? '<button class="qh-icon-sm qh-icon-sm--danger" onclick="TazkeerQuranDownloads.deleteSurahDownloads(\'' + reciterId + '\',' + s.number + ')" title="حذف السورة المحمّلة"><i class="fas fa-trash-alt"></i></button>'
              : '<button class="qh-icon-sm" onclick="TazkeerQuranDownloads.startDownload(\'' + reciterId + '\',\'surah\',' + s.number + ',\'سورة ' + s.name + '\')" title="تنزيل السورة"><i class="fas fa-cloud-arrow-down"></i></button>') +
          "</div>" +
        "</div>";
    }
    return html || '<div class="qh-empty">لا توجد سورة مطابقة للبحث</div>';
  }

  function renderAudioLibraryView(container) {
    if (!container) return;
    var audio = global.TazkeerQuranAudio;
    var data = global.TazkeerQuranData;
    if (!audio || !data) return;

    var reciterId = _uiState.selectedReciterId || audio.getActiveReciter().id;
    _uiState.selectedReciterId = reciterId;
    var reciter = audio.getReciterById(reciterId) || audio.RECITERS[0];
    var recStats = getReciterStats(reciter.id);
    var jobSnap = getJobState();

    var selectedItems = buildDownloadItems(reciter.id, _uiState.scopeType, _uiState.scopeValue);
    var estBytes = estimateDownloadSizeBytes(reciter.id, selectedItems.length);

    var netLabel = _storageInfo.isOnline === false
      ? "غير متصل بالإنترنت"
      : _storageInfo.isWifi === true
        ? "متصل عبر Wi-Fi"
        : _storageInfo.isWifi === false
          ? "بيانات الهاتف"
          : "متصل بالإنترنت";

    var scopeSelectorHtml = "";
    if (_uiState.scopeType === "surah") {
      var surahs = data.isLoaded() ? data.getAllSurahs() : [];
      scopeSelectorHtml =
        '<select class="qh-select" onchange="TazkeerQuranDownloads.setScopeValue(this.value)">' +
        surahs.map(function (s) {
          return '<option value="' + s.number + '"' + (_uiState.scopeValue === s.number ? " selected" : "") + ">" + toArabic(s.number) + ". سورة " + s.name + " (" + toArabic(s.ayahCount) + " آية)</option>";
        }).join("") +
        "</select>";
    } else if (_uiState.scopeType === "juz") {
      scopeSelectorHtml =
        '<select class="qh-select" onchange="TazkeerQuranDownloads.setScopeValue(this.value)">' +
        data.JUZ_BOUNDARIES.map(function (j) {
          return '<option value="' + j.juz + '"' + (_uiState.scopeValue === j.juz ? " selected" : "") + ">" + j.name + " (الجزء " + toArabic(j.juz) + ")</option>";
        }).join("") +
        "</select>";
    } else {
      scopeSelectorHtml = '<div class="qh-scope-note">يشمل جميع سور القرآن الكريم (١١٤ سورة — ٦٢٣٦ آية) للقارئ المختار.</div>';
    }

    container.innerHTML =
      '<div class="qh-library">' +
        // 1. Reciter cards
        '<div class="qh-section-head"><h3><i class="fas fa-microphone"></i> اختر القارئ</h3><span class="qh-muted">' + netLabel + "</span></div>" +
        '<div class="qh-reciter-strip">' +
          audio.RECITERS.map(function (r) {
            var rs = getReciterStats(r.id);
            var active = r.id === reciter.id;
            return '<button class="qh-reciter-card' + (active ? " is-active" : "") + '" onclick="TazkeerQuranDownloads.selectReciterForLibrary(\'' + r.id + '\')">' +
              '<div class="qh-reciter-card__top">' +
                '<span class="qh-reciter-name">' + r.shortName + "</span>" +
                (r.recommendedForHifz ? '<span class="qh-tag-gold">للحفظ</span>' : "") +
              "</div>" +
              '<div class="qh-reciter-style">' + r.style + " • " + r.bitrateKbps + " kbps</div>" +
              '<div class="qh-reciter-dl">' +
                (rs.ayahCount > 0
                  ? '<i class="fas fa-check-circle"></i> ' + toArabic(rs.ayahCount) + " آية (" + formatBytes(rs.totalBytes) + ")"
                  : "غير محمّل بعد") +
              "</div>" +
            "</button>";
          }).join("") +
        "</div>" +

        // 2. Active download banner
        (jobSnap.status !== "idle" && jobSnap.status !== "cancelled"
          ? '<div class="pt-card qh-dl-banner" data-status="' + jobSnap.status + '">' +
              '<div class="qh-dl-banner__top">' +
                '<div><strong>' + (jobSnap.scopeLabel || "تنزيل التلاوة") + '</strong>' +
                  '<div class="qh-muted">' + toArabic(jobSnap.completed) + " من " + toArabic(jobSnap.total) + " آية (" + toArabic(jobSnap.percent) + "٪)" +
                  (jobSnap.failed > 0 ? " • فشل " + toArabic(jobSnap.failed) : "") + "</div>" +
                "</div>" +
                '<span class="qh-badge">' +
                  (jobSnap.status === "downloading" ? "جارٍ التنزيل" : jobSnap.status === "paused" ? "متوقف مؤقتاً" : jobSnap.status === "completed" ? "مكتمل" : "تنبيه") +
                "</span>" +
              "</div>" +
              '<div class="pt-bar"><div class="pt-bar__fill" style="width:' + jobSnap.percent + '%"></div></div>' +
              (jobSnap.error ? '<div class="qh-dl-error">' + jobSnap.error + "</div>" : "") +
              '<div class="qh-dl-actions">' +
                (jobSnap.status === "downloading"
                  ? '<button class="qh-btn" onclick="TazkeerQuranDownloads.pauseDownload()"><i class="fas fa-pause"></i> إيقاف مؤقت</button>'
                  : jobSnap.status === "paused" || jobSnap.status === "error"
                    ? '<button class="qh-btn qh-btn--primary" onclick="TazkeerQuranDownloads.resumeDownload()"><i class="fas fa-play"></i> استئناف</button>'
                    : "") +
                (jobSnap.failed > 0
                  ? '<button class="qh-btn" onclick="TazkeerQuranDownloads.retryFailed()"><i class="fas fa-rotate-right"></i> إعادة الفاشل</button>'
                  : "") +
                (jobSnap.status !== "completed"
                  ? '<button class="qh-btn qh-btn--danger" onclick="TazkeerQuranDownloads.cancelDownload()"><i class="fas fa-xmark"></i> إلغاء</button>'
                  : "") +
              "</div>" +
            "</div>"
          : "") +

        // 3. Offline Download Planner Card
        '<div class="pt-card qh-dl-card">' +
          '<div class="qh-dl-card__head">' +
            '<div><h4><i class="fas fa-cloud-arrow-down"></i> مدير التنزيل دون اتصال</h4>' +
            '<div class="qh-muted">' + reciter.name + " — " + reciter.riwayah + "</div></div>" +
            (recStats.ayahCount > 0
              ? '<button class="qh-btn qh-btn--danger qh-btn--sm" onclick="TazkeerQuranDownloads.deleteReciterDownloads(\'' + reciter.id + '\')"><i class="fas fa-trash"></i> حذف تلاوات القارئ</button>'
              : "") +
          "</div>" +

          '<div class="pt-seg qh-scope-seg">' +
            '<button class="pt-seg__btn' + (_uiState.scopeType === "surah" ? " active" : "") + '" onclick="TazkeerQuranDownloads.setScopeType(\'surah\')">سورة</button>' +
            '<button class="pt-seg__btn' + (_uiState.scopeType === "juz" ? " active" : "") + '" onclick="TazkeerQuranDownloads.setScopeType(\'juz\')">جزء كامل</button>' +
            '<button class="pt-seg__btn' + (_uiState.scopeType === "full" ? " active" : "") + '" onclick="TazkeerQuranDownloads.setScopeType(\'full\')">القرآن كاملاً</button>' +
          "</div>" +

          scopeSelectorHtml +

          '<div class="qh-dl-meta-grid">' +
            '<div><span class="qh-muted">الحجم التقديري</span><strong>~' + formatBytes(estBytes) + '</strong></div>' +
            '<div><span class="qh-muted">مستخدم للصوت</span><strong>' + formatBytes(_storageInfo.usedAudioBytes) + '</strong></div>' +
            '<div><span class="qh-muted">المساحة المتاحة</span><strong>' + (_storageInfo.availableBytes !== null ? formatBytes(_storageInfo.availableBytes) : "حسب الجهاز") + '</strong></div>' +
          "</div>" +

          '<label class="qh-toggle-row">' +
            '<span>التحميل عبر شبكة Wi-Fi فقط</span>' +
            '<input type="checkbox"' + (_prefs.wifiOnly ? " checked" : "") + ' onchange="TazkeerQuranDownloads.setWifiOnly(this.checked)" />' +
          "</label>" +

          '<button class="qh-btn qh-btn--primary qh-btn--block" onclick="TazkeerQuranDownloads.confirmAndStartSelectedDownload()">' +
            '<i class="fas fa-download"></i> تنزيل ' +
            (_uiState.scopeType === "full" ? "المصحف الصوتي كاملاً" : _uiState.scopeType === "juz" ? "الجزء المختار" : "السورة المختارة") +
          "</button>" +

          '<div class="qh-attribution-note"><i class="fas fa-circle-info"></i> ' + reciter.licensingNote + " • الأحجام المعروضة تقديرية بحسب معدل البت وتُحفظ ملفات الصوت بمعزل تام عن صفحات المصحف المصوّر.</div>" +
        "</div>" +

        // 4. Surah Streaming & Per-Surah Offline List
        '<div class="qh-section-head"><h3><i class="fas fa-list-ul"></i> سور المصحف الصوتي</h3></div>' +
        '<div class="pt-qsearch">' +
          '<i class="fas fa-magnifying-glass"></i>' +
          '<input type="text" placeholder="ابحث عن سورة للاستماع أو التنزيل..." value="' + (_uiState.surahFilter || "").replace(/"/g, "&quot;") + '" oninput="TazkeerQuranDownloads.setSurahFilter(this.value)" />' +
        "</div>" +
        '<div class="qh-audio-surah-list" id="qhAudioSurahList">' + renderSurahAudioListHtml(reciter.id) + "</div>" +
      "</div>";
  }

  var api = {
    AUDIO_CACHE_NAME: AUDIO_CACHE_NAME,
    DOWNLOAD_PREFS_KEY: DOWNLOAD_PREFS_KEY,

    buildDownloadItems: buildDownloadItems,
    estimateDownloadSizeBytes: estimateDownloadSizeBytes,
    formatBytes: formatBytes,

    syncReciterIndex: syncReciterIndex,
    syncAllReciters: syncAllReciters,
    refreshStorageInfo: refreshStorageInfo,
    getReciterStats: getReciterStats,
    getSurahDownloadStatus: getSurahDownloadStatus,
    getJobState: getJobState,
    subscribe: subscribe,

    resolveLocalAudioSource: resolveLocalAudioSource,
    startDownload: startDownload,
    pauseDownload: pauseDownload,
    resumeDownload: resumeDownload,
    cancelDownload: cancelDownload,
    retryFailed: retryFailed,
    deleteReciterDownloads: deleteReciterDownloads,
    deleteSurahDownloads: deleteSurahDownloads,
    setWifiOnly: setWifiOnly,

    selectReciterForLibrary: selectReciterForLibrary,
    setScopeType: setScopeType,
    setScopeValue: setScopeValue,
    setSurahFilter: setSurahFilter,
    confirmAndStartSelectedDownload: confirmAndStartSelectedDownload,
    renderAudioLibraryView: renderAudioLibraryView
  };

  global.TazkeerQuranDownloads = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
