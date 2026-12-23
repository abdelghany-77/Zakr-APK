import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { createBackupPayload, validateBackupPayload } from "../js/core/storage-schema.mjs";

const require = createRequire(import.meta.url);
const ROOT = process.cwd();

// Provide clean isolated in-memory storage mock for Node tests
function createMockStorage() {
  const map = new Map();
  return {
    get: (k, fb = null) => (map.has(k) ? map.get(k) : fb),
    set: (k, v) => { map.set(k, String(v)); return true; },
    remove: (k) => map.delete(k),
    getJSON: (k, fb = null) => {
      if (!map.has(k)) return fb;
      try { return JSON.parse(map.get(k)); } catch { return fb; }
    },
    setJSON: (k, v) => { map.set(k, JSON.stringify(v)); return true; },
    _raw: map,
  };
}

globalThis.SafeStorage = createMockStorage();

const QuranData = require(path.join(ROOT, "js/features/quran/quran-data.js"));
const QuranAudio = require(path.join(ROOT, "js/features/quran/quran-audio.js"));
const QuranDownloads = require(path.join(ROOT, "js/features/quran/quran-downloads.js"));
const QuranPlanner = require(path.join(ROOT, "js/features/quran/quran-planner.js"));
const QuranHifz = require(path.join(ROOT, "js/features/quran/quran-hifz.js"));

const rawDataset = JSON.parse(
  fs.readFileSync(path.join(ROOT, "data/quran-uthmani.json"), "utf8")
);
QuranData.indexDataset(rawDataset);

test("Verified Tanzil Uthmani dataset has exact 114 surahs, 6236 ayahs, and intact Basmalah separation", () => {
  assert.equal(QuranData.isLoaded(), true);
  const meta = QuranData.getMeta();
  assert.equal(meta.surahCount, 114);
  assert.equal(meta.ayahCount, 6236);
  assert.match(meta.source, /Tanzil/i);
  assert.match(meta.license, /CC BY 3\.0/i);

  const fatihah = QuranData.getSurah(1);
  assert.equal(fatihah.ayahCount, 7);
  assert.equal(fatihah.bismillah, null); // Basmalah IS Ayah 1 in Al-Fatihah
  assert.equal(fatihah.verses[0].text, "بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ");

  const baqarah = QuranData.getSurah(2);
  assert.equal(baqarah.ayahCount, 286);
  assert.equal(baqarah.bismillah, "بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ");
  assert.equal(baqarah.verses[0].text, "الٓمٓ");

  const tawbah = QuranData.getSurah(9);
  assert.equal(tawbah.bismillah, null);

  const lastVerse = QuranData.getVerse(114, 6);
  assert.equal(lastVerse.key, "114:6");
  assert.equal(lastVerse.page, 604);
  assert.equal(lastVerse.juz, 30);
  assert.equal(lastVerse.hizbQuarter, 240);
  assert.equal(lastVerse.globalNumber, 6236);
  assert.equal(lastVerse.audioFile, "114006.mp3");
});

test("Deterministic verse keys, audio filenames, range validation, and search work accurately", () => {
  assert.equal(QuranData.formatVerseKey(2, 255), "2:255");
  assert.deepEqual(QuranData.parseVerseKey("2:255"), { surah: 2, ayah: 255, key: "2:255" });
  assert.equal(QuranData.parseVerseKey("2:999"), null);
  assert.equal(QuranData.formatAudioFileName(2, 255), "002255.mp3");
  assert.deepEqual(QuranData.parseAudioFileName("002255.mp3"), { surah: 2, ayah: 255, key: "2:255" });

  assert.equal(QuranData.validateVerseRange(2, 1, 5).valid, true);
  assert.equal(QuranData.validateVerseRange(2, 10, 5).valid, false);
  assert.equal(QuranData.validateVerseRange(1, 1, 8).valid, false);
  assert.equal(QuranData.validateVerseRange(115, 1, 1).valid, false);

  const hizb = QuranData.getHizbInfo(240);
  assert.equal(hizb.hizb, 60);
  assert.equal(hizb.rub, 4);

  const hits = QuranData.searchVerses("قل هو الله احد");
  assert.ok(hits.some((v) => v.key === "112:1"));
  // Ensure search never mutates stored Uthmani text
  assert.equal(QuranData.getVerse(112, 1).text, "قُلْ هُوَ ٱللَّهُ أَحَدٌ");
});

test("Centralized Audio Engine builds valid queues and handles repeat/range/sleep transitions", () => {
  assert.ok(QuranAudio.RECITERS.length >= 5);
  assert.equal(
    QuranAudio.getRemoteVerseUrl("husary_muallim", 1, 1),
    "https://everyayah.com/data/Husary_Muallim_128kbps/001001.mp3"
  );

  const rangeQ = QuranAudio.buildQueueForScope("range", 1, 2, 4);
  assert.deepEqual(rangeQ.map((x) => x.key), ["1:2", "1:3", "1:4"]);

  // Verse repeat 3x
  const t1 = QuranAudio.computeNextTransition({
    verseRepeat: 3, verseRepeatDone: 0, queue: rangeQ, queueIndex: 0, playScope: "range"
  });
  assert.equal(t1.action, "repeat_verse");
  assert.equal(t1.verseRepeatDone, 1);

  // Move to next verse after 3rd repetition
  const t2 = QuranAudio.computeNextTransition({
    verseRepeat: 3, verseRepeatDone: 2, queue: rangeQ, queueIndex: 0, playScope: "range"
  });
  assert.equal(t2.action, "next_verse");
  assert.equal(t2.nextIndex, 1);

  // Repeat entire passage at end of range
  const t3 = QuranAudio.computeNextTransition({
    verseRepeat: 1, verseRepeatDone: 0, passageRepeat: 2, passageRepeatDone: 0,
    queue: rangeQ, queueIndex: 2, playScope: "range"
  });
  assert.equal(t3.action, "repeat_passage");
  assert.equal(t3.nextIndex, 0);

  // Stop at end of surah when sleepTimerMode is end_of_surah
  const t4 = QuranAudio.computeNextTransition({
    verseRepeat: 1, verseRepeatDone: 0, repeatSurah: true, sleepTimerMode: "end_of_surah",
    queue: rangeQ, queueIndex: 2, playScope: "surah"
  });
  assert.equal(t4.action, "stop");
  assert.equal(t4.reason, "sleep_timer");
});

test("Download manager isolates audio cache namespace and computes exact Surah/Juz/Full scopes", () => {
  assert.equal(QuranDownloads.AUDIO_CACHE_NAME, "tazkeer-quran-audio-v1");
  assert.notEqual(QuranDownloads.AUDIO_CACHE_NAME, "tazkeer-quran-pages-v1");

  const surahItems = QuranDownloads.buildDownloadItems("husary_muallim", "surah", 1);
  assert.equal(surahItems.length, 7);
  assert.equal(surahItems[0].fileName, "001001.mp3");

  const juz30Items = QuranDownloads.buildDownloadItems("alafasy", "juz", 30);
  assert.equal(juz30Items.length, 564);

  const fullItems = QuranDownloads.buildDownloadItems("husary_murattal", "full", 1);
  assert.equal(fullItems.length, 6236);

  const est = QuranDownloads.estimateDownloadSizeBytes("husary_murattal", 7);
  assert.ok(est > 500000);
});

test("Hifz testing modes mask and reveal verses accurately across Modes A–D", () => {
  const hiddenSet = new Set(["1:3"]);
  const revealedSet = new Set();

  assert.equal(
    QuranHifz.getVerseDisplayMask("1:3", 3, { testMode: "none", hiddenVerses: hiddenSet, temporarilyRevealed: revealedSet }),
    "full"
  );
  assert.equal(
    QuranHifz.getVerseDisplayMask("1:3", 3, { testMode: "single", hiddenVerses: hiddenSet, temporarilyRevealed: revealedSet }),
    "hidden"
  );
  assert.equal(
    QuranHifz.getVerseDisplayMask("1:2", 2, { testMode: "range", rangeStart: 2, rangeEnd: 5, temporarilyRevealed: revealedSet }),
    "hidden"
  );
  assert.equal(
    QuranHifz.getVerseDisplayMask("1:6", 6, { testMode: "range", rangeStart: 2, rangeEnd: 5, temporarilyRevealed: revealedSet }),
    "full"
  );
  assert.equal(
    QuranHifz.getVerseDisplayMask("1:2", 2, { testMode: "first_word", rangeStart: 1, rangeEnd: 7, temporarilyRevealed: revealedSet }),
    "first_word"
  );
  assert.equal(
    QuranHifz.getVerseDisplayMask("1:2", 2, { testMode: "number_only", rangeStart: 1, rangeEnd: 7, temporarilyRevealed: revealedSet }),
    "number_only"
  );

  // Temporary reveal overrides mask
  revealedSet.add("1:2");
  assert.equal(
    QuranHifz.getVerseDisplayMask("1:2", 2, { testMode: "number_only", rangeStart: 1, rangeEnd: 7, temporarilyRevealed: revealedSet }),
    "full"
  );
});

test("Hifz pagination splits long Surahs by authentic Mushaf pages and scopes verses accurately", () => {
  const baqarah = QuranData.getSurah(2);
  const pages = QuranHifz.getSurahPages(baqarah);

  // Al-Baqarah spans Madina Mushaf pages 2..49 (48 pages)
  assert.equal(pages.length, 48);
  assert.equal(pages[0].page, 2);
  assert.equal(pages[0].firstAyah, 1);
  assert.equal(pages[0].lastAyah, 5);
  assert.equal(pages[pages.length - 1].page, 49);
  assert.equal(pages[pages.length - 1].lastAyah, 286);

  // Page scope returns only the 5 verses of page 2 instead of all 286
  const page2Verses = QuranHifz.getVisibleVersesForScope(baqarah, { viewScope: "page", currentPage: 2 });
  assert.deepEqual(page2Verses.map((v) => v.key), ["2:1", "2:2", "2:3", "2:4", "2:5"]);

  // Passage focus scope returns only selected memorization range
  const rangeVerses = QuranHifz.getVisibleVersesForScope(baqarah, {
    viewScope: "range",
    rangeStart: 255,
    rangeEnd: 257,
  });
  assert.deepEqual(rangeVerses.map((v) => v.key), ["2:255", "2:256", "2:257"]);

  // Full Surah scope returns all 286 verses
  const fullVerses = QuranHifz.getVisibleVersesForScope(baqarah, { viewScope: "surah" });
  assert.equal(fullVerses.length, 286);

  // Out-of-bounds page safely falls back to the first page of the Surah
  assert.equal(QuranHifz.resolveEffectivePage(baqarah, 999), 2);
  assert.equal(QuranHifz.resolveEffectivePage(baqarah, 42), 42);
});

test("Memorization Planner spaced repetition & stats stay strictly isolated from Khatmah state", () => {
  // Seed legacy Khatmah state to prove zero mutation
  const khatmahSnapshot = JSON.stringify({ isActive: true, totalPagesRead: 42, lastReadPage: 42 });
  globalThis.SafeStorage.set("tazkeer_khatmah", khatmahSnapshot);

  // Spaced repetition schedule checks
  const s1 = QuranPlanner.computeNextReviewSchedule(null, "MEMORIZED", [0, 1, 3, 7, 14, 30], "2026-05-01");
  assert.equal(s1.intervalStep, 1);
  assert.equal(s1.nextReviewDate, "2026-05-02");

  const s2 = QuranPlanner.computeNextReviewSchedule(s1, "MASTERED", [0, 1, 3, 7, 14, 30], "2026-05-02");
  assert.equal(s2.intervalStep, 2);
  assert.equal(s2.nextReviewDate, "2026-05-05");

  const sReset = QuranPlanner.computeNextReviewSchedule(s2, "NEEDS_REVISION", [0, 1, 3, 7, 14, 30], "2026-05-05");
  assert.equal(sReset.intervalStep, 0);
  assert.equal(sReset.nextReviewDate, "2026-05-05");

  // Explicitly mark all 7 verses of Al-Fatihah as MEMORIZED/MASTERED
  for (let a = 1; a <= 7; a++) {
    QuranPlanner.setVerseStatus(`1:${a}`, a <= 3 ? "MASTERED" : "MEMORIZED", { todayISO: "2026-05-01" });
  }
  // Mark 2:1 as NEEDS_REVISION
  QuranPlanner.setVerseStatus("2:1", "NEEDS_REVISION", { todayISO: "2026-05-01" });

  const stats = QuranPlanner.computeStats("2026-05-01");
  assert.equal(stats.memorizedCount, 7);
  assert.equal(stats.masteredCount, 3);
  assert.equal(stats.needsRevisionCount, 1);
  assert.equal(stats.completedSurahs.length, 1);
  assert.equal(stats.completedSurahs[0].surah, 1);
  assert.equal(stats.surahsInProgress.length, 1);
  assert.equal(stats.surahsInProgress[0].surah, 2);
  assert.ok(stats.dueRevisionKeys.includes("2:1"));

  // Khatmah state remains 100% untouched
  assert.equal(globalThis.SafeStorage.get("tazkeer_khatmah"), khatmahSnapshot);

  // Backup payload validation with all new Quran ecosystem metadata keys
  const exportedKeys = Object.fromEntries(globalThis.SafeStorage._raw.entries());
  const backup = createBackupPayload(exportedKeys);
  const validation = validateBackupPayload(backup);
  assert.equal(validation.valid, true);
  assert.ok(backup.keys[QuranPlanner.PLANNER_STORAGE_KEY]);
});
