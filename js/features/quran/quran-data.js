/**
 * ============================================================================
 * Tazkeer — Unified Quran Data Repository & IndexedDB Layer
 * ============================================================================
 * - Loads verified Tanzil Uthmani Quran text (Version 1.1, CC BY 3.0) from
 *   local bundled dataset (`data/quran-uthmani.json`) with zero alteration to
 *   Quranic characters.
 * - Provides deterministic `surah:ayah` canonical IDs, Surah/Juz/Page/Hizb/Rub
 *   mappings, diacritic-insensitive Arabic search, and cached Al-Tafsir Al-Muyassar.
 * - Manages dedicated IndexedDB (`tazkeer_quran_db`) for Tafsir cache,
 *   local personal voice recordings, and offline audio download manifests.
 * - Strict isolation: never touches `tazkeer_khatmah`, `tazkeer_quran_bookmark`,
 *   or `tazkeer-quran-pages-v1`.
 */
(function (global) {
  "use strict";

  var DB_NAME = "tazkeer_quran_db";
  var DB_VERSION = 1;
  var STORE_TAFSIR = "tafsir_cache";
  var STORE_RECORDINGS = "voice_recordings";
  var STORE_DOWNLOAD_INDEX = "download_index";
  var MODE_STORAGE_KEY = "tazkeer_quran_mode_v1";
  var DATA_URL = "data/quran-uthmani.json";

  var TOTAL_SURAHS = 114;
  var TOTAL_AYAHS = 6236;
  var TOTAL_PAGES = 604;
  var TOTAL_JUZ = 30;

  var SURAH_AYAH_COUNTS = [
    7, 286, 200, 176, 120, 165, 206, 75, 129, 109, 123, 111, 43, 52, 99, 128,
    111, 110, 98, 135, 112, 78, 118, 64, 77, 227, 93, 88, 69, 60, 34, 30, 73,
    54, 45, 83, 182, 88, 75, 85, 54, 53, 89, 59, 37, 35, 38, 29, 18, 45, 60,
    49, 62, 55, 78, 96, 29, 22, 24, 13, 14, 11, 11, 18, 12, 12, 30, 52, 52,
    44, 28, 28, 20, 56, 40, 31, 50, 40, 46, 42, 29, 19, 36, 25, 22, 17, 19,
    26, 30, 20, 15, 21, 11, 8, 8, 19, 5, 8, 8, 11, 11, 8, 3, 9, 5, 4, 7, 3,
    6, 3, 5, 4, 5, 6
  ];

  var MEDINAN_SURAHS = new Set([
    2, 3, 4, 5, 8, 9, 13, 22, 24, 33, 47, 48, 49, 55, 57, 58, 59, 60, 61, 62,
    63, 64, 65, 66, 76, 98, 99, 110
  ]);

  // Exact Juz start boundaries (surah, ayah) matching Madina Mushaf
  var JUZ_BOUNDARIES = [
    { juz: 1, surah: 1, ayah: 1, page: 1, name: "الجزء الأول" },
    { juz: 2, surah: 2, ayah: 142, page: 22, name: "الجزء الثاني" },
    { juz: 3, surah: 2, ayah: 253, page: 42, name: "الجزء الثالث" },
    { juz: 4, surah: 3, ayah: 93, page: 62, name: "الجزء الرابع" },
    { juz: 5, surah: 4, ayah: 24, page: 82, name: "الجزء الخامس" },
    { juz: 6, surah: 4, ayah: 148, page: 102, name: "الجزء السادس" },
    { juz: 7, surah: 5, ayah: 82, page: 121, name: "الجزء السابع" },
    { juz: 8, surah: 6, ayah: 111, page: 142, name: "الجزء الثامن" },
    { juz: 9, surah: 7, ayah: 88, page: 162, name: "الجزء التاسع" },
    { juz: 10, surah: 8, ayah: 41, page: 182, name: "الجزء العاشر" },
    { juz: 11, surah: 9, ayah: 93, page: 201, name: "الجزء الحادي عشر" },
    { juz: 12, surah: 11, ayah: 6, page: 222, name: "الجزء الثاني عشر" },
    { juz: 13, surah: 12, ayah: 53, page: 242, name: "الجزء الثالث عشر" },
    { juz: 14, surah: 15, ayah: 1, page: 262, name: "الجزء الرابع عشر" },
    { juz: 15, surah: 17, ayah: 1, page: 282, name: "الجزء الخامس عشر" },
    { juz: 16, surah: 18, ayah: 75, page: 302, name: "الجزء السادس عشر" },
    { juz: 17, surah: 21, ayah: 1, page: 322, name: "الجزء السابع عشر" },
    { juz: 18, surah: 23, ayah: 1, page: 342, name: "الجزء الثامن عشر" },
    { juz: 19, surah: 25, ayah: 21, page: 362, name: "الجزء التاسع عشر" },
    { juz: 20, surah: 27, ayah: 56, page: 382, name: "الجزء العشرون" },
    { juz: 21, surah: 29, ayah: 46, page: 402, name: "الجزء الحادي والعشرون" },
    { juz: 22, surah: 33, ayah: 31, page: 422, name: "الجزء الثاني والعشرون" },
    { juz: 23, surah: 36, ayah: 28, page: 442, name: "الجزء الثالث والعشرون" },
    { juz: 24, surah: 39, ayah: 32, page: 462, name: "الجزء الرابع والعشرون" },
    { juz: 25, surah: 41, ayah: 47, page: 482, name: "الجزء الخامس والعشرون" },
    { juz: 26, surah: 46, ayah: 1, page: 502, name: "الجزء السادس والعشرون" },
    { juz: 27, surah: 51, ayah: 31, page: 522, name: "الجزء السابع والعشرون" },
    { juz: 28, surah: 58, ayah: 1, page: 542, name: "الجزء الثامن والعشرون" },
    { juz: 29, surah: 67, ayah: 1, page: 562, name: "الجزء التاسع والعشرون" },
    { juz: 30, surah: 78, ayah: 1, page: 582, name: "الجزء الثلاثون" }
  ];

  var _dataset = null;
  var _loadPromise = null;
  var _surahMap = null;
  var _verseMap = null;
  var _juzVersesMap = null;
  var _pageVersesMap = null;
  var _tafsirMemCache = new Map();
  var _dbPromise = null;

  // ── Pure Deterministic Helpers ────────────────────────────────────────────

  function isValidSurahNumber(surah) {
    var n = Number(surah);
    return Number.isInteger(n) && n >= 1 && n <= TOTAL_SURAHS;
  }

  function getAyahCountForSurah(surah) {
    if (!isValidSurahNumber(surah)) return 0;
    return SURAH_AYAH_COUNTS[surah - 1] || 0;
  }

  function isValidVerse(surah, ayah) {
    var s = Number(surah);
    var a = Number(ayah);
    if (!isValidSurahNumber(s)) return false;
    return Number.isInteger(a) && a >= 1 && a <= SURAH_AYAH_COUNTS[s - 1];
  }

  function formatVerseKey(surah, ayah) {
    return Number(surah) + ":" + Number(ayah);
  }

  function parseVerseKey(key) {
    if (typeof key !== "string") return null;
    var parts = key.split(":");
    if (parts.length !== 2) return null;
    var s = parseInt(parts[0], 10);
    var a = parseInt(parts[1], 10);
    if (!isValidVerse(s, a)) return null;
    return { surah: s, ayah: a, key: s + ":" + a };
  }

  function formatAudioFileName(surah, ayah) {
    var s = String(Number(surah)).padStart(3, "0");
    var a = String(Number(ayah)).padStart(3, "0");
    return s + a + ".mp3";
  }

  function parseAudioFileName(fileName) {
    if (typeof fileName !== "string") return null;
    var m = fileName.match(/^(\d{3})(\d{3})\.mp3$/);
    if (!m) return null;
    var s = parseInt(m[1], 10);
    var a = parseInt(m[2], 10);
    if (!isValidVerse(s, a)) return null;
    return { surah: s, ayah: a, key: s + ":" + a };
  }

  function validateVerseRange(surah, startAyah, endAyah) {
    var s = Number(surah);
    if (!isValidSurahNumber(s)) {
      return { valid: false, reason: "رقم السورة غير صالح" };
    }
    var maxAyah = SURAH_AYAH_COUNTS[s - 1];
    var start = Number(startAyah);
    var end = Number(endAyah);
    if (!Number.isInteger(start) || start < 1 || start > maxAyah) {
      return { valid: false, reason: "رقم آية البداية خارج حدود السورة" };
    }
    if (!Number.isInteger(end) || end < 1 || end > maxAyah) {
      return { valid: false, reason: "رقم آية النهاية خارج حدود السورة" };
    }
    if (start > end) {
      return { valid: false, reason: "آية البداية يجب أن تكون قبل أو تساوي آية النهاية" };
    }
    return { valid: true, surah: s, startAyah: start, endAyah: end, count: end - start + 1 };
  }

  function getHizbInfo(hizbQuarter) {
    var hq = Math.max(1, Math.min(240, Number(hizbQuarter) || 1));
    var hizb = Math.ceil(hq / 4);
    var rubInHizb = ((hq - 1) % 4) + 1;
    var rubLabels = ["بداية الحزب", "ربع الحزب", "نصف الحزب", "ثلاثة أرباع الحزب"];
    return {
      hizbQuarter: hq,
      hizb: hizb,
      rub: rubInHizb,
      rubLabel: rubLabels[rubInHizb - 1]
    };
  }

  function normalizeSearchArabic(text) {
    if (!text) return "";
    return String(text)
      .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g, "")
      .replace(/ٱ/g, "ا")
      .replace(/[أإآ]/g, "ا")
      .replace(/ى/g, "ي")
      .replace(/ة/g, "ه")
      .replace(/\u0640/g, "")
      .trim();
  }

  function toArabicDigits(num) {
    if (global.TazkeerUtils && typeof global.TazkeerUtils.toArabicDigits === "function") {
      return global.TazkeerUtils.toArabicDigits(num);
    }
    var digits = ["٠", "١", "٢", "٣", "٤", "٥", "٦", "٧", "٨", "٩"];
    return String(num).replace(/[0-9]/g, function (d) {
      return digits[parseInt(d, 10)];
    });
  }

  function extractFirstWord(uthmaniText) {
    if (!uthmaniText) return "";
    var trimmed = String(uthmaniText).trim();
    var parts = trimmed.split(/\s+/);
    if (parts.length <= 1) return trimmed;
    // Skip standalone Quranic stop marks if present at token 0
    if (parts[0].length <= 1 && parts.length > 2) {
      return parts[0] + " " + parts[1];
    }
    return parts[0];
  }

  // ── IndexedDB Layer ───────────────────────────────────────────────────────

  function openDb() {
    if (_dbPromise) return _dbPromise;
    if (typeof indexedDB === "undefined") {
      return Promise.resolve(null);
    }
    _dbPromise = new Promise(function (resolve) {
      try {
        var req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = function (ev) {
          var db = ev.target.result;
          if (!db.objectStoreNames.contains(STORE_TAFSIR)) {
            db.createObjectStore(STORE_TAFSIR, { keyPath: "surah" });
          }
          if (!db.objectStoreNames.contains(STORE_RECORDINGS)) {
            db.createObjectStore(STORE_RECORDINGS, { keyPath: "verseKey" });
          }
          if (!db.objectStoreNames.contains(STORE_DOWNLOAD_INDEX)) {
            db.createObjectStore(STORE_DOWNLOAD_INDEX, { keyPath: "reciterId" });
          }
        };
        req.onsuccess = function (ev) {
          resolve(ev.target.result);
        };
        req.onerror = function () {
          resolve(null);
        };
      } catch (_) {
        resolve(null);
      }
    });
    return _dbPromise;
  }

  function idbGet(storeName, key) {
    return openDb().then(function (db) {
      if (!db) return null;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(storeName, "readonly");
          var req = tx.objectStore(storeName).get(key);
          req.onsuccess = function () { resolve(req.result || null); };
          req.onerror = function () { resolve(null); };
        } catch (_) {
          resolve(null);
        }
      });
    });
  }

  function idbPut(storeName, value) {
    return openDb().then(function (db) {
      if (!db) return false;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(storeName, "readwrite");
          var req = tx.objectStore(storeName).put(value);
          req.onsuccess = function () { resolve(true); };
          req.onerror = function () { resolve(false); };
        } catch (_) {
          resolve(false);
        }
      });
    });
  }

  function idbDelete(storeName, key) {
    return openDb().then(function (db) {
      if (!db) return false;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(storeName, "readwrite");
          var req = tx.objectStore(storeName).delete(key);
          req.onsuccess = function () { resolve(true); };
          req.onerror = function () { resolve(false); };
        } catch (_) {
          resolve(false);
        }
      });
    });
  }

  function idbGetAllKeys(storeName) {
    return openDb().then(function (db) {
      if (!db) return [];
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(storeName, "readonly");
          var req = tx.objectStore(storeName).getAllKeys();
          req.onsuccess = function () { resolve(req.result || []); };
          req.onerror = function () { resolve([]); };
        } catch (_) {
          resolve([]);
        }
      });
    });
  }

  // ── Dataset Indexing ──────────────────────────────────────────────────────

  function indexDataset(raw) {
    if (!raw || !Array.isArray(raw.surahs) || raw.surahs.length !== TOTAL_SURAHS) {
      throw new Error("بيانات النص القرآني غير مكتملة أو تالفة");
    }

    var surahMap = new Map();
    var verseMap = new Map();
    var juzMap = new Map();
    var pageMap = new Map();
    var totalCount = 0;

    for (var i = 0; i < raw.surahs.length; i++) {
      var s = raw.surahs[i];
      var sNum = s.s;
      var verses = [];
      for (var j = 0; j < s.a.length; j++) {
        var row = s.a[j];
        var ayahNum = row[0];
        var key = sNum + ":" + ayahNum;
        var verseObj = {
          key: key,
          surah: sNum,
          surahName: s.n,
          ayah: ayahNum,
          text: row[1], // Untouched verified Tanzil Uthmani string
          page: row[2],
          juz: row[3],
          hizbQuarter: row[4],
          globalNumber: row[5],
          sajda: row[6] || 0,
          audioFile: formatAudioFileName(sNum, ayahNum)
        };
        verses.push(verseObj);
        verseMap.set(key, verseObj);

        if (!juzMap.has(verseObj.juz)) juzMap.set(verseObj.juz, []);
        juzMap.get(verseObj.juz).push(verseObj);

        if (!pageMap.has(verseObj.page)) pageMap.set(verseObj.page, []);
        pageMap.get(verseObj.page).push(verseObj);

        totalCount++;
      }

      surahMap.set(sNum, {
        number: sNum,
        name: s.n,
        bismillah: s.b || null,
        revelationType: MEDINAN_SURAHS.has(sNum) ? "مدنية" : "مكية",
        ayahCount: verses.length,
        startPage: verses.length ? verses[0].page : 1,
        endPage: verses.length ? verses[verses.length - 1].page : 1,
        startJuz: verses.length ? verses[0].juz : 1,
        verses: verses
      });
    }

    if (totalCount !== TOTAL_AYAHS) {
      throw new Error("عدد الآيات غير مطابق (" + totalCount + " / " + TOTAL_AYAHS + ")");
    }

    _dataset = raw;
    _surahMap = surahMap;
    _verseMap = verseMap;
    _juzVersesMap = juzMap;
    _pageVersesMap = pageMap;
    return _dataset;
  }

  async function ensureLoaded() {
    if (_dataset) return _dataset;
    if (_loadPromise) return _loadPromise;

    _loadPromise = (async function () {
      var res = await fetch(DATA_URL, { cache: "force-cache" });
      if (!res || !res.ok) {
        res = await fetch("./" + DATA_URL);
      }
      if (!res || !res.ok) {
        throw new Error("تعذر تحميل ملف النص القرآني الموثّق");
      }
      var json = await res.json();
      return indexDataset(json);
    })().catch(function (err) {
      _loadPromise = null;
      throw err;
    });

    return _loadPromise;
  }

  function getMeta() {
    return _dataset && _dataset.meta ? _dataset.meta : {
      source: "Tanzil Quran Text (Uthmani, Version 1.1)",
      sourceUrl: "https://tanzil.net",
      license: "Creative Commons Attribution 3.0 (CC BY 3.0)",
      licenseUrl: "https://tanzil.net/docs/Text_License",
      surahCount: TOTAL_SURAHS,
      ayahCount: TOTAL_AYAHS
    };
  }

  function getSurah(surahNumber) {
    if (!_surahMap) return null;
    return _surahMap.get(Number(surahNumber)) || null;
  }

  function getAllSurahs() {
    if (!_surahMap) return [];
    var list = [];
    for (var i = 1; i <= TOTAL_SURAHS; i++) {
      var s = _surahMap.get(i);
      if (s) list.push(s);
    }
    return list;
  }

  function getVerse(surahNumber, ayahNumber) {
    if (!_verseMap) return null;
    return _verseMap.get(formatVerseKey(surahNumber, ayahNumber)) || null;
  }

  function getVerseByKey(verseKey) {
    if (!_verseMap) return null;
    return _verseMap.get(verseKey) || null;
  }

  function getVersesBySurah(surahNumber) {
    var s = getSurah(surahNumber);
    return s ? s.verses : [];
  }

  function getVersesInRange(surahNumber, startAyah, endAyah) {
    var check = validateVerseRange(surahNumber, startAyah, endAyah);
    if (!check.valid) return [];
    var s = getSurah(check.surah);
    if (!s) return [];
    return s.verses.slice(check.startAyah - 1, check.endAyah);
  }

  function getVersesByJuz(juzNumber) {
    if (!_juzVersesMap) return [];
    return _juzVersesMap.get(Number(juzNumber)) || [];
  }

  function getVersesByPage(pageNumber) {
    if (!_pageVersesMap) return [];
    return _pageVersesMap.get(Number(pageNumber)) || [];
  }

  function getAllVerses() {
    if (!_surahMap) return [];
    var all = [];
    for (var i = 1; i <= TOTAL_SURAHS; i++) {
      var s = _surahMap.get(i);
      if (s) {
        for (var j = 0; j < s.verses.length; j++) {
          all.push(s.verses[j]);
        }
      }
    }
    return all;
  }

  function searchVerses(query, limit) {
    var maxResults = limit || 30;
    var norm = normalizeSearchArabic(query);
    if (!norm || norm.length < 2 || !_surahMap) return [];
    var matches = [];
    for (var i = 1; i <= TOTAL_SURAHS; i++) {
      var s = _surahMap.get(i);
      if (!s) continue;
      for (var j = 0; j < s.verses.length; j++) {
        var v = s.verses[j];
        if (normalizeSearchArabic(v.text).indexOf(norm) !== -1) {
          matches.push(v);
          if (matches.length >= maxResults) return matches;
        }
      }
    }
    return matches;
  }

  // ── Tafsir Loader (Al-Tafsir Al-Muyassar via AlQuran.cloud + IndexedDB) ──

  async function getVerseTafsir(surahNumber, ayahNumber) {
    var sNum = Number(surahNumber);
    var aNum = Number(ayahNumber);
    if (!isValidVerse(sNum, aNum)) {
      return { ok: false, error: "آية غير صالحة" };
    }

    if (_tafsirMemCache.has(sNum)) {
      var cached = _tafsirMemCache.get(sNum);
      if (cached && cached[aNum]) {
        return {
          ok: true,
          text: cached[aNum],
          source: "التفسير الميسّر (مجمع الملك فهد لطباعة المصحف الشريف — عبر AlQuran.cloud)",
          cached: true
        };
      }
    }

    var idbEntry = await idbGet(STORE_TAFSIR, sNum);
    if (idbEntry && idbEntry.ayahs && idbEntry.ayahs[aNum]) {
      _tafsirMemCache.set(sNum, idbEntry.ayahs);
      return {
        ok: true,
        text: idbEntry.ayahs[aNum],
        source: "التفسير الميسّر (مجمع الملك فهد لطباعة المصحف الشريف — عبر AlQuran.cloud)",
        cached: true
      };
    }

    try {
      var url = "https://api.alquran.cloud/v1/surah/" + sNum + "/ar.muyassar";
      var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      var timer = controller ? setTimeout(function () { controller.abort(); }, 10000) : null;
      var resp = await fetch(url, controller ? { signal: controller.signal } : undefined);
      if (timer) clearTimeout(timer);
      if (!resp || !resp.ok) throw new Error("تعذر الاتصال بمصدر التفسير");
      var json = await resp.json();
      if (!json || json.code !== 200 || !json.data || !Array.isArray(json.data.ayahs)) {
        throw new Error("استجابة التفسير غير صالحة");
      }
      var map = {};
      for (var i = 0; i < json.data.ayahs.length; i++) {
        var item = json.data.ayahs[i];
        map[item.numberInSurah] = item.text;
      }
      _tafsirMemCache.set(sNum, map);
      await idbPut(STORE_TAFSIR, { surah: sNum, ayahs: map, savedAt: Date.now() });
      return {
        ok: true,
        text: map[aNum] || "لم يتوفر نص التفسير لهذه الآية.",
        source: "التفسير الميسّر (مجمع الملك فهد لطباعة المصحف الشريف — عبر AlQuran.cloud)",
        cached: false
      };
    } catch (err) {
      return {
        ok: false,
        error: "يتطلب عرض التفسير لأول مرة اتصالاً بالإنترنت، وسيُحفظ تلقائياً للقراءة لاحقاً دون اتصال."
      };
    }
  }

  // ── Personal Voice Recordings (Strictly Local IndexedDB) ─────────────────

  async function saveVoiceRecording(verseKey, blob, durationMs) {
    if (!parseVerseKey(verseKey) || !blob) return false;
    return idbPut(STORE_RECORDINGS, {
      verseKey: verseKey,
      blob: blob,
      mimeType: blob.type || "audio/webm",
      durationMs: Math.max(0, Number(durationMs) || 0),
      createdAt: Date.now()
    });
  }

  async function getVoiceRecording(verseKey) {
    return idbGet(STORE_RECORDINGS, verseKey);
  }

  async function deleteVoiceRecording(verseKey) {
    return idbDelete(STORE_RECORDINGS, verseKey);
  }

  async function listVoiceRecordingKeys() {
    return idbGetAllKeys(STORE_RECORDINGS);
  }

  // ── Download Index Persistence (IndexedDB) ────────────────────────────────

  async function getDownloadIndex(reciterId) {
    var rec = await idbGet(STORE_DOWNLOAD_INDEX, reciterId);
    return rec || { reciterId: reciterId, files: {}, updatedAt: 0 };
  }

  async function saveDownloadIndex(reciterId, filesMap) {
    return idbPut(STORE_DOWNLOAD_INDEX, {
      reciterId: reciterId,
      files: filesMap || {},
      updatedAt: Date.now()
    });
  }

  async function clearDownloadIndex(reciterId) {
    return idbDelete(STORE_DOWNLOAD_INDEX, reciterId);
  }

  // ── Mode Preference (Independent of Khatmah) ──────────────────────────────

  function getSavedMode() {
    var raw = global.SafeStorage
      ? global.SafeStorage.get(MODE_STORAGE_KEY, "reading")
      : (typeof localStorage !== "undefined" ? localStorage.getItem(MODE_STORAGE_KEY) : "reading");
    if (raw === "hifz" || raw === "audio" || raw === "planner" || raw === "reading") {
      return raw;
    }
    return "reading";
  }

  function saveMode(mode) {
    var valid = (mode === "hifz" || mode === "audio" || mode === "planner") ? mode : "reading";
    if (global.SafeStorage) {
      global.SafeStorage.set(MODE_STORAGE_KEY, valid);
    } else if (typeof localStorage !== "undefined") {
      try { localStorage.setItem(MODE_STORAGE_KEY, valid); } catch (_) {}
    }
    return valid;
  }

  var api = {
    TOTAL_SURAHS: TOTAL_SURAHS,
    TOTAL_AYAHS: TOTAL_AYAHS,
    TOTAL_PAGES: TOTAL_PAGES,
    TOTAL_JUZ: TOTAL_JUZ,
    SURAH_AYAH_COUNTS: SURAH_AYAH_COUNTS,
    JUZ_BOUNDARIES: JUZ_BOUNDARIES,
    MODE_STORAGE_KEY: MODE_STORAGE_KEY,

    ensureLoaded: ensureLoaded,
    indexDataset: indexDataset,
    isLoaded: function () { return Boolean(_dataset); },
    getMeta: getMeta,

    isValidSurahNumber: isValidSurahNumber,
    getAyahCountForSurah: getAyahCountForSurah,
    isValidVerse: isValidVerse,
    formatVerseKey: formatVerseKey,
    parseVerseKey: parseVerseKey,
    formatAudioFileName: formatAudioFileName,
    parseAudioFileName: parseAudioFileName,
    validateVerseRange: validateVerseRange,
    getHizbInfo: getHizbInfo,
    normalizeSearchArabic: normalizeSearchArabic,
    toArabicDigits: toArabicDigits,
    extractFirstWord: extractFirstWord,

    getSurah: getSurah,
    getAllSurahs: getAllSurahs,
    getVerse: getVerse,
    getVerseByKey: getVerseByKey,
    getVersesBySurah: getVersesBySurah,
    getVersesInRange: getVersesInRange,
    getVersesByJuz: getVersesByJuz,
    getVersesByPage: getVersesByPage,
    getAllVerses: getAllVerses,
    searchVerses: searchVerses,

    getVerseTafsir: getVerseTafsir,

    saveVoiceRecording: saveVoiceRecording,
    getVoiceRecording: getVoiceRecording,
    deleteVoiceRecording: deleteVoiceRecording,
    listVoiceRecordingKeys: listVoiceRecordingKeys,

    getDownloadIndex: getDownloadIndex,
    saveDownloadIndex: saveDownloadIndex,
    clearDownloadIndex: clearDownloadIndex,

    getSavedMode: getSavedMode,
    saveMode: saveMode
  };

  global.TazkeerQuranData = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
