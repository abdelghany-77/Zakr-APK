/**
 * ============================================================================
 * Tazkeer — Memorization & Spaced-Repetition Revision Planner
 * ============================================================================
 * - Completely independent from Khatmah reading statistics (`tazkeer_khatmah`).
 * - Versioned persistence key: `tazkeer_quran_planner_v1`.
 * - Tracks per-verse (`surah:ayah`) status:
 *     NEW | IN_PROGRESS | NEEDS_REVISION | MEMORIZED | MASTERED
 * - Transparent spaced-repetition schedule (default intervals: 0, 1, 3, 7, 14, 30 days,
 *   user-customizable) + configurable daily plan & rest days.
 * - Never auto-marks a verse as memorized simply from listening to audio.
 */
(function (global) {
  "use strict";

  var PLANNER_STORAGE_KEY = "tazkeer_quran_planner_v1";
  var SCHEMA_VERSION = 1;

  var STATUSES = {
    NEW: "NEW",
    IN_PROGRESS: "IN_PROGRESS",
    NEEDS_REVISION: "NEEDS_REVISION",
    MEMORIZED: "MEMORIZED",
    MASTERED: "MASTERED"
  };

  var STATUS_LABELS = {
    NEW: "لم تُحفظ بعد",
    IN_PROGRESS: "قيد الحفظ",
    NEEDS_REVISION: "تحتاج مراجعة",
    MEMORIZED: "محفوظة",
    MASTERED: "محفوظة بإتقان"
  };

  var DEFAULT_INTERVALS = [0, 1, 3, 7, 14, 30];

  var DAY_NAMES = [
    { id: 6, label: "السبت" },
    { id: 0, label: "الأحد" },
    { id: 1, label: "الإثنين" },
    { id: 2, label: "الثلاثاء" },
    { id: 3, label: "الأربعاء" },
    { id: 4, label: "الخميس" },
    { id: 5, label: "الجمعة" }
  ];

  function getTodayISO(nowDate) {
    var d = nowDate ? new Date(nowDate) : new Date();
    var y = d.getFullYear();
    var m = String(d.getMonth() + 1).padStart(2, "0");
    var day = String(d.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + day;
  }

  function addDaysISO(baseISO, daysToAdd) {
    var parts = String(baseISO).split("-");
    var d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    d.setDate(d.getDate() + (Number(daysToAdd) || 0));
    return getTodayISO(d);
  }

  function getDefaultState() {
    return {
      version: SCHEMA_VERSION,
      plan: {
        dailyNewTarget: 5,
        dailyRevisionTarget: 20,
        activeDays: [0, 1, 2, 3, 4, 6], // Rest day: Friday (5) by default, fully customizable
        reminderTime: "06:00",
        intervals: DEFAULT_INTERVALS.slice()
      },
      records: {}, // verseKey -> { status, updatedAt, lastReviewedAt, nextReviewDate, intervalStep, reviewCount, note, favorite }
      dailyLog: {} // YYYY-MM-DD -> { newCount, revisionCount, sessions }
    };
  }

  var _state = loadState();
  var _listeners = new Set();

  function loadState() {
    var def = getDefaultState();
    try {
      var parsed = global.SafeStorage
        ? global.SafeStorage.getJSON(PLANNER_STORAGE_KEY)
        : (typeof localStorage !== "undefined" ? JSON.parse(localStorage.getItem(PLANNER_STORAGE_KEY) || "null") : null);
      if (parsed && typeof parsed === "object") {
        return {
          version: SCHEMA_VERSION,
          plan: Object.assign({}, def.plan, parsed.plan || {}),
          records: (parsed.records && typeof parsed.records === "object") ? parsed.records : {},
          dailyLog: (parsed.dailyLog && typeof parsed.dailyLog === "object") ? parsed.dailyLog : {}
        };
      }
    } catch (_) {}
    return def;
  }

  function saveState() {
    try {
      if (global.SafeStorage) global.SafeStorage.setJSON(PLANNER_STORAGE_KEY, _state);
      else if (typeof localStorage !== "undefined") localStorage.setItem(PLANNER_STORAGE_KEY, JSON.stringify(_state));
    } catch (_) {}
  }

  function emit() {
    _listeners.forEach(function (fn) {
      try { fn(_state); } catch (_) {}
    });
  }

  function subscribe(fn) {
    if (typeof fn === "function") {
      _listeners.add(fn);
      return function () { _listeners.delete(fn); };
    }
    return function () {};
  }

  function toArabic(num) {
    return global.TazkeerQuranData ? global.TazkeerQuranData.toArabicDigits(num) : String(num);
  }

  // ── Pure Spaced-Repetition Scheduler (Unit-Testable) ──────────────────────

  function computeNextReviewSchedule(currentRecord, newStatus, intervals, todayISO) {
    var today = todayISO || getTodayISO();
    var steps = Array.isArray(intervals) && intervals.length >= 2 ? intervals : DEFAULT_INTERVALS;
    var prevStep = currentRecord && typeof currentRecord.intervalStep === "number" ? currentRecord.intervalStep : 0;

    if (newStatus === STATUSES.NEW) {
      return { intervalStep: 0, nextReviewDate: null };
    }
    if (newStatus === STATUSES.IN_PROGRESS) {
      return { intervalStep: 0, nextReviewDate: addDaysISO(today, steps[1] || 1) };
    }
    if (newStatus === STATUSES.NEEDS_REVISION) {
      return { intervalStep: 0, nextReviewDate: today };
    }
    if (newStatus === STATUSES.MEMORIZED) {
      var nextStep = Math.min(steps.length - 1, Math.max(1, prevStep + 1));
      var days = Math.max(1, Number(steps[nextStep]) || 1);
      return { intervalStep: nextStep, nextReviewDate: addDaysISO(today, days) };
    }
    if (newStatus === STATUSES.MASTERED) {
      var masterStep = Math.min(steps.length - 1, Math.max(2, prevStep + 1));
      var masterDays = Math.max(3, Number(steps[masterStep]) || 7);
      return { intervalStep: masterStep, nextReviewDate: addDaysISO(today, masterDays) };
    }
    return { intervalStep: prevStep, nextReviewDate: null };
  }

  // ── Record Mutations (Explicit User Actions Only) ─────────────────────────

  function getVerseRecord(verseKey) {
    return _state.records[verseKey] || {
      status: STATUSES.NEW,
      updatedAt: 0,
      lastReviewedAt: 0,
      nextReviewDate: null,
      intervalStep: 0,
      reviewCount: 0,
      note: "",
      favorite: false
    };
  }

  function setVerseStatus(verseKey, newStatus, opts) {
    if (!STATUSES[newStatus]) return null;
    var today = (opts && opts.todayISO) || getTodayISO();
    var prev = _state.records[verseKey] || getVerseRecord(verseKey);
    var wasMemorized = prev.status === STATUSES.MEMORIZED || prev.status === STATUSES.MASTERED;
    var isNowMemorized = newStatus === STATUSES.MEMORIZED || newStatus === STATUSES.MASTERED;

    var sched = computeNextReviewSchedule(prev, newStatus, _state.plan.intervals, today);
    var now = Date.now();

    var updated = {
      status: newStatus,
      updatedAt: now,
      lastReviewedAt: now,
      nextReviewDate: sched.nextReviewDate,
      intervalStep: sched.intervalStep,
      reviewCount: (prev.reviewCount || 0) + 1,
      note: (opts && typeof opts.note === "string") ? opts.note : (prev.note || ""),
      favorite: Boolean(prev.favorite)
    };

    _state.records[verseKey] = updated;

    // Update independent memorization daily log
    if (!_state.dailyLog[today]) {
      _state.dailyLog[today] = { newCount: 0, revisionCount: 0, sessions: 0 };
    }
    if (!wasMemorized && isNowMemorized) {
      _state.dailyLog[today].newCount += 1;
    } else if (wasMemorized && (isNowMemorized || newStatus === STATUSES.NEEDS_REVISION)) {
      _state.dailyLog[today].revisionCount += 1;
    }
    _state.dailyLog[today].sessions += 1;

    saveState();
    emit();
    return updated;
  }

  function setRangeStatus(surah, startAyah, endAyah, newStatus) {
    var data = global.TazkeerQuranData;
    if (!data) return 0;
    var check = data.validateVerseRange(surah, startAyah, endAyah);
    if (!check.valid) return 0;
    var count = 0;
    for (var a = check.startAyah; a <= check.endAyah; a++) {
      setVerseStatus(data.formatVerseKey(check.surah, a), newStatus);
      count++;
    }
    return count;
  }

  function toggleFavorite(verseKey) {
    var prev = getVerseRecord(verseKey);
    _state.records[verseKey] = Object.assign({}, prev, {
      favorite: !prev.favorite,
      updatedAt: Date.now()
    });
    saveState();
    emit();
    return _state.records[verseKey].favorite;
  }

  function setVerseNote(verseKey, noteText) {
    var prev = getVerseRecord(verseKey);
    _state.records[verseKey] = Object.assign({}, prev, {
      note: String(noteText || "").trim(),
      updatedAt: Date.now()
    });
    saveState();
    emit();
  }

  function updatePlan(patch) {
    if (!patch || typeof patch !== "object") return _state.plan;
    if (patch.dailyNewTarget !== undefined) {
      _state.plan.dailyNewTarget = Math.min(100, Math.max(1, Number(patch.dailyNewTarget) || 5));
    }
    if (patch.dailyRevisionTarget !== undefined) {
      _state.plan.dailyRevisionTarget = Math.min(300, Math.max(1, Number(patch.dailyRevisionTarget) || 20));
    }
    if (Array.isArray(patch.activeDays)) {
      _state.plan.activeDays = patch.activeDays.filter(function (d) { return d >= 0 && d <= 6; });
    }
    if (typeof patch.reminderTime === "string" && /^\d{2}:\d{2}$/.test(patch.reminderTime)) {
      _state.plan.reminderTime = patch.reminderTime;
    }
    if (Array.isArray(patch.intervals) && patch.intervals.length >= 2) {
      _state.plan.intervals = patch.intervals
        .map(function (n) { return Math.max(0, Math.min(180, Number(n) || 0)); })
        .sort(function (a, b) { return a - b; });
    }
    saveState();
    emit();
    return _state.plan;
  }

  function toggleActiveDay(dayIndex) {
    var days = _state.plan.activeDays.slice();
    var idx = days.indexOf(dayIndex);
    if (idx !== -1) {
      if (days.length > 1) days.splice(idx, 1);
    } else {
      days.push(dayIndex);
    }
    updatePlan({ activeDays: days });
  }

  // ── Accurate Analytics (Strictly Independent from Khatmah) ────────────────

  function computeStats(todayISO) {
    var today = todayISO || getTodayISO();
    var data = global.TazkeerQuranData;
    var totalQuranVerses = data ? data.TOTAL_AYAHS : 6236;

    var memorizedCount = 0;
    var masteredCount = 0;
    var inProgressCount = 0;
    var needsRevisionCount = 0;
    var favorites = [];
    var dueRevisionKeys = [];
    var surahCounts = {}; // surahNum -> { memorized, total, touched }

    Object.keys(_state.records).forEach(function (key) {
      var rec = _state.records[key];
      if (!rec) return;
      var parsed = data ? data.parseVerseKey(key) : null;
      var sNum = parsed ? parsed.surah : Number(key.split(":")[0]);

      if (rec.favorite) favorites.push(key);

      if (!surahCounts[sNum]) {
        surahCounts[sNum] = {
          surah: sNum,
          memorized: 0,
          inProgress: 0,
          needsRevision: 0,
          total: data ? data.getAyahCountForSurah(sNum) : 0
        };
      }

      if (rec.status === STATUSES.MASTERED) {
        masteredCount++;
        memorizedCount++;
        surahCounts[sNum].memorized++;
      } else if (rec.status === STATUSES.MEMORIZED) {
        memorizedCount++;
        surahCounts[sNum].memorized++;
      } else if (rec.status === STATUSES.IN_PROGRESS) {
        inProgressCount++;
        surahCounts[sNum].inProgress++;
      } else if (rec.status === STATUSES.NEEDS_REVISION) {
        needsRevisionCount++;
        surahCounts[sNum].needsRevision++;
      }

      if (
        rec.status === STATUSES.NEEDS_REVISION ||
        ((rec.status === STATUSES.MEMORIZED || rec.status === STATUSES.MASTERED) &&
          rec.nextReviewDate && rec.nextReviewDate <= today)
      ) {
        dueRevisionKeys.push(key);
      }
    });

    // Sort due revisions by surah then ayah
    dueRevisionKeys.sort(function (a, b) {
      var pa = a.split(":").map(Number);
      var pb = b.split(":").map(Number);
      return pa[0] !== pb[0] ? pa[0] - pb[0] : pa[1] - pb[1];
    });

    var surahsInProgress = [];
    var completedSurahs = [];
    Object.keys(surahCounts).forEach(function (k) {
      var sc = surahCounts[k];
      if (sc.total > 0 && sc.memorized >= sc.total) {
        completedSurahs.push(sc);
      } else if (sc.memorized > 0 || sc.inProgress > 0 || sc.needsRevision > 0) {
        surahsInProgress.push(sc);
      }
    });
    surahsInProgress.sort(function (a, b) { return a.surah - b.surah; });

    // Calculate completed Juz accurately from dataset if loaded
    var completedJuzCount = 0;
    if (data && data.isLoaded()) {
      for (var j = 1; j <= data.TOTAL_JUZ; j++) {
        var jVerses = data.getVersesByJuz(j);
        if (!jVerses.length) continue;
        var allMem = true;
        for (var vi = 0; vi < jVerses.length; vi++) {
          var r = _state.records[jVerses[vi].key];
          if (!r || (r.status !== STATUSES.MEMORIZED && r.status !== STATUSES.MASTERED)) {
            allMem = false;
            break;
          }
        }
        if (allMem) completedJuzCount++;
      }
    }

    // Streak & 7-day weekly progress
    var streakDays = 0;
    var cursor = today;
    for (var d = 0; d < 365; d++) {
      var log = _state.dailyLog[cursor];
      var hadActivity = log && ((log.newCount || 0) + (log.revisionCount || 0) + (log.sessions || 0)) > 0;
      if (hadActivity) {
        streakDays++;
        cursor = addDaysISO(cursor, -1);
      } else if (d === 0) {
        // Allow today not yet completed while keeping yesterday's active streak
        cursor = addDaysISO(cursor, -1);
      } else {
        break;
      }
    }

    var weekly = [];
    for (var w = 6; w >= 0; w--) {
      var iso = addDaysISO(today, -w);
      var entry = _state.dailyLog[iso] || { newCount: 0, revisionCount: 0, sessions: 0 };
      weekly.push({
        date: iso,
        newCount: entry.newCount || 0,
        revisionCount: entry.revisionCount || 0,
        total: (entry.newCount || 0) + (entry.revisionCount || 0)
      });
    }

    var todayLog = _state.dailyLog[today] || { newCount: 0, revisionCount: 0, sessions: 0 };

    return {
      totalQuranVerses: totalQuranVerses,
      memorizedCount: memorizedCount,
      masteredCount: masteredCount,
      inProgressCount: inProgressCount,
      needsRevisionCount: needsRevisionCount,
      overallPercent: Number(((memorizedCount / totalQuranVerses) * 100).toFixed(2)),
      surahsInProgress: surahsInProgress,
      completedSurahs: completedSurahs,
      completedJuzCount: completedJuzCount,
      dueRevisionKeys: dueRevisionKeys,
      favorites: favorites,
      streakDays: streakDays,
      weekly: weekly,
      todayLog: todayLog
    };
  }

  function getSurahProgress(surahNumber) {
    var data = global.TazkeerQuranData;
    var total = data ? data.getAyahCountForSurah(surahNumber) : 0;
    var memorized = 0;
    var mastered = 0;
    var needsRevision = 0;
    for (var a = 1; a <= total; a++) {
      var r = _state.records[surahNumber + ":" + a];
      if (!r) continue;
      if (r.status === STATUSES.MASTERED) { mastered++; memorized++; }
      else if (r.status === STATUSES.MEMORIZED) { memorized++; }
      else if (r.status === STATUSES.NEEDS_REVISION) { needsRevision++; }
    }
    return {
      total: total,
      memorized: memorized,
      mastered: mastered,
      needsRevision: needsRevision,
      percent: total > 0 ? Math.round((memorized / total) * 100) : 0
    };
  }

  // ── Planner Dashboard UI ──────────────────────────────────────────────────

  function openRevisionForKey(verseKey) {
    var parsed = global.TazkeerQuranData ? global.TazkeerQuranData.parseVerseKey(verseKey) : null;
    if (!parsed) return;
    if (global.TazkeerQuranHifz && typeof global.TazkeerQuranHifz.openSurah === "function") {
      global.TazkeerQuranHifz.openSurah(parsed.surah, {
        focusAyah: parsed.ayah,
        testMode: "sequential",
        rangeStart: parsed.ayah,
        rangeEnd: Math.min(global.TazkeerQuranData.getAyahCountForSurah(parsed.surah), parsed.ayah + 4)
      });
    }
  }

  function savePlanFromForm() {
    var newEl = document.getElementById("qhPlanNewTarget");
    var revEl = document.getElementById("qhPlanRevTarget");
    var remEl = document.getElementById("qhPlanReminder");
    var intEl = document.getElementById("qhPlanIntervals");

    var patch = {};
    if (newEl) patch.dailyNewTarget = Number(newEl.value);
    if (revEl) patch.dailyRevisionTarget = Number(revEl.value);
    if (remEl && remEl.value) patch.reminderTime = remEl.value;
    if (intEl && intEl.value) {
      var parsedIntervals = intEl.value.split(/[,،\s]+/).map(Number).filter(function (n) { return !Number.isNaN(n) && n >= 0; });
      if (parsedIntervals.length >= 2) patch.intervals = parsedIntervals;
    }

    updatePlan(patch);
    if (typeof global.showNotification === "function") {
      global.showNotification("تم حفظ خطة الحفظ والمراجعة بنجاح ✅");
    }
    var host = document.getElementById("qhPlannerHost");
    if (host) renderPlannerView(host);
  }

  function renderPlannerView(container) {
    if (!container) return;
    var stats = computeStats();
    var data = global.TazkeerQuranData;
    var plan = _state.plan;

    var maxWeekly = 1;
    for (var i = 0; i < stats.weekly.length; i++) {
      if (stats.weekly[i].total > maxWeekly) maxWeekly = stats.weekly[i].total;
    }

    var todayNewPct = Math.min(100, Math.round((stats.todayLog.newCount / Math.max(1, plan.dailyNewTarget)) * 100));
    var todayRevPct = Math.min(100, Math.round((stats.todayLog.revisionCount / Math.max(1, plan.dailyRevisionTarget)) * 100));

    var dueListHtml = "";
    if (stats.dueRevisionKeys.length > 0) {
      var shown = stats.dueRevisionKeys.slice(0, 12);
      dueListHtml = shown.map(function (k) {
        var v = data && data.isLoaded() ? data.getVerseByKey(k) : null;
        var rec = getVerseRecord(k);
        var label = v ? ("سورة " + v.surahName + " — آية " + toArabic(v.ayah)) : k;
        return '<button class="qh-due-item" onclick="TazkeerQuranPlanner.openRevisionForKey(\'' + k + '\')">' +
          '<div><strong>' + label + '</strong><span class="qh-muted">' + STATUS_LABELS[rec.status] + "</span></div>" +
          '<span class="qh-badge qh-badge--warn">راجع الآن <i class="fas fa-arrow-left"></i></span>' +
        "</button>";
      }).join("");
      if (stats.dueRevisionKeys.length > shown.length) {
        dueListHtml += '<div class="qh-muted" style="text-align:center;margin-top:6px">و ' + toArabic(stats.dueRevisionKeys.length - shown.length) + " آية أخرى مستحقة للمراجعة</div>";
      }
    } else {
      dueListHtml = '<div class="qh-empty"><i class="fas fa-check-double"></i> لا توجد آيات متأخرة للمراجعة اليوم. ابدأ بحفظ آيات جديدة من وضع الحفظ!</div>';
    }

    var surahsInProgressHtml = "";
    if (stats.surahsInProgress.length > 0) {
      surahsInProgressHtml = stats.surahsInProgress.map(function (sc) {
        var s = data && data.isLoaded() ? data.getSurah(sc.surah) : null;
        var pct = sc.total > 0 ? Math.round((sc.memorized / sc.total) * 100) : 0;
        return '<button class="qh-surah-prog-row" onclick="TazkeerQuranHifz.openSurah(' + sc.surah + ')">' +
          '<div class="qh-surah-prog-row__top">' +
            '<strong>سورة ' + (s ? s.name : toArabic(sc.surah)) + '</strong>' +
            '<span class="qh-muted">' + toArabic(sc.memorized) + " / " + toArabic(sc.total) + " (" + toArabic(pct) + "٪)</span>" +
          "</div>" +
          '<div class="pt-bar"><div class="pt-bar__fill" style="width:' + pct + '%"></div></div>' +
        "</button>";
      }).join("");
    } else {
      surahsInProgressHtml = '<div class="qh-empty">لم تبدأ تسجيل حفظ أي سورة بعد.</div>';
    }

    container.innerHTML =
      '<div class="qh-planner">' +
        // 1. Hero overall memorization progress (strictly separate from Khatmah)
        '<div class="pt-card qh-planner-hero">' +
          '<div class="pt-ring pt-khatma__ring" style="--p:' + Math.min(100, Math.round(stats.overallPercent)) + '">' +
            '<span class="pt-khatma__ring-num">' + toArabic(stats.overallPercent) + "٪</span>" +
          "</div>" +
          '<div class="qh-planner-hero__body">' +
            '<h3>إنجاز الحفظ الشخصي</h3>' +
            '<p class="qh-muted">' + toArabic(stats.memorizedCount) + " من " + toArabic(stats.totalQuranVerses) + " آية محفوظة (بما فيها " + toArabic(stats.masteredCount) + " بإتقان)</p>" +
            '<div class="qh-planner-streak"><i class="fas fa-fire"></i> سلسلة الحفظ: <strong>' + toArabic(stats.streakDays) + " يوم</strong></div>" +
          "</div>" +
        "</div>" +

        // 2. 4 KPI stats grid
        '<div class="qh-kpi-grid">' +
          '<div class="pt-card qh-kpi"><span class="qh-kpi__val">' + toArabic(stats.dueRevisionKeys.length) + '</span><span class="qh-kpi__lbl">مستحقة للمراجعة</span></div>' +
          '<div class="pt-card qh-kpi"><span class="qh-kpi__val">' + toArabic(stats.surahsInProgress.length) + '</span><span class="qh-kpi__lbl">سور قيد الحفظ</span></div>' +
          '<div class="pt-card qh-kpi"><span class="qh-kpi__val">' + toArabic(stats.completedSurahs.length) + '</span><span class="qh-kpi__lbl">سور مكتملة</span></div>' +
          '<div class="pt-card qh-kpi"><span class="qh-kpi__val">' + toArabic(stats.completedJuzCount) + '</span><span class="qh-kpi__lbl">أجزاء مكتملة</span></div>' +
        "</div>" +

        // 3. Today's Goal Progress
        '<div class="pt-card qh-plan-today">' +
          '<h4><i class="fas fa-bullseye"></i> هدف اليوم</h4>' +
          '<div class="qh-goal-line">' +
            '<div><span>حفظ جديد اليوم</span><strong>' + toArabic(stats.todayLog.newCount) + " / " + toArabic(plan.dailyNewTarget) + " آية</strong></div>" +
            '<div class="pt-bar"><div class="pt-bar__fill" style="width:' + todayNewPct + '%"></div></div>' +
          "</div>" +
          '<div class="qh-goal-line">' +
            '<div><span>مراجعة اليوم</span><strong>' + toArabic(stats.todayLog.revisionCount) + " / " + toArabic(plan.dailyRevisionTarget) + " آية</strong></div>" +
            '<div class="pt-bar"><div class="pt-bar__fill pt-bar__fill--gd" style="width:' + todayRevPct + '%"></div></div>' +
          "</div>" +
        "</div>" +

        // 4. Due for Revision Queue
        '<div class="pt-card qh-due-card">' +
          '<div class="qh-section-head"><h4><i class="fas fa-clock-rotate-left"></i> جدول المراجعة المستحقة اليوم</h4><span class="qh-badge">' + toArabic(stats.dueRevisionKeys.length) + "</span></div>" +
          '<div class="qh-due-list">' + dueListHtml + "</div>" +
        "</div>" +

        // 5. Weekly Memorization Activity
        '<div class="pt-card qh-weekly-card">' +
          '<h4><i class="fas fa-chart-column"></i> نشاط الحفظ والمراجعة (آخر ٧ أيام)</h4>' +
          '<div class="qh-week-bars">' +
            stats.weekly.map(function (day) {
              var h = day.total > 0 ? Math.max(12, Math.round((day.total / maxWeekly) * 100)) : 4;
              var shortDay = day.date.slice(5);
              return '<div class="qh-week-col">' +
                '<span class="qh-week-num">' + toArabic(day.total) + "</span>" +
                '<div class="qh-week-track"><div class="qh-week-fill" style="height:' + h + '%"></div></div>' +
                '<span class="qh-week-lbl">' + shortDay + "</span>" +
              "</div>";
            }).join("") +
          "</div>" +
        "</div>" +

        // 6. Surahs in Progress
        '<div class="pt-card qh-surahs-prog-card">' +
          '<h4><i class="fas fa-book-open-reader"></i> السور قيد الحفظ</h4>' +
          surahsInProgressHtml +
        "</div>" +

        // 7. Configurable Plan & Spaced Repetition Settings
        '<div class="pt-card qh-plan-settings">' +
          '<h4><i class="fas fa-sliders"></i> إعدادات خطة الحفظ والمراجعة المتباعدة</h4>' +
          '<div class="qh-form-grid">' +
            '<label><span>هدف الحفظ اليومي (آيات)</span><input id="qhPlanNewTarget" type="number" min="1" max="100" value="' + plan.dailyNewTarget + '" /></label>' +
            '<label><span>هدف المراجعة اليومي (آيات)</span><input id="qhPlanRevTarget" type="number" min="1" max="300" value="' + plan.dailyRevisionTarget + '" /></label>' +
            '<label><span>وقت التذكير المفضّل</span><input id="qhPlanReminder" type="time" value="' + plan.reminderTime + '" /></label>' +
            '<label><span>فترات المراجعة المتباعدة (أيام)</span><input id="qhPlanIntervals" type="text" dir="ltr" value="' + plan.intervals.join(", ") + '" /></label>' +
          "</div>" +
          '<div class="qh-days-label">أيام الحفظ (اضغط لتحديد أيام الراحة):</div>' +
          '<div class="qh-chip-row">' +
            DAY_NAMES.map(function (d) {
              var on = plan.activeDays.indexOf(d.id) !== -1;
              return '<button class="qh-chip' + (on ? " is-active" : "") + '" onclick="TazkeerQuranPlanner.toggleActiveDay(' + d.id + '); TazkeerQuranPlanner.renderPlannerView(document.getElementById(\'qhPlannerHost\'))">' + d.label + "</button>";
            }).join("") +
          "</div>" +
          '<button class="qh-btn qh-btn--primary qh-btn--block" style="margin-top:10px" onclick="TazkeerQuranPlanner.savePlanFromForm()"><i class="fas fa-floppy-disk"></i> حفظ الخطة</button>' +
          '<div class="qh-attribution-note"><i class="fas fa-shield-halved"></i> إحصاءات الحفظ والمراجعة منفصلة تماماً عن قراءة الختمة، ولا تُحتسب الآية محفوظة إلا بتأكيدك اليدوي.</div>' +
        "</div>" +
      "</div>";
  }

  function reloadFromStorage() {
    _state = loadState();
    emit();
  }

  var api = {
    PLANNER_STORAGE_KEY: PLANNER_STORAGE_KEY,
    STATUSES: STATUSES,
    STATUS_LABELS: STATUS_LABELS,
    DEFAULT_INTERVALS: DEFAULT_INTERVALS,

    getTodayISO: getTodayISO,
    addDaysISO: addDaysISO,
    computeNextReviewSchedule: computeNextReviewSchedule,

    getState: function () { return _state; },
    reloadFromStorage: reloadFromStorage,
    subscribe: subscribe,

    getVerseRecord: getVerseRecord,
    setVerseStatus: setVerseStatus,
    setRangeStatus: setRangeStatus,
    toggleFavorite: toggleFavorite,
    setVerseNote: setVerseNote,
    updatePlan: updatePlan,
    toggleActiveDay: toggleActiveDay,

    computeStats: computeStats,
    getSurahProgress: getSurahProgress,

    openRevisionForKey: openRevisionForKey,
    savePlanFromForm: savePlanFromForm,
    renderPlannerView: renderPlannerView
  };

  global.TazkeerQuranPlanner = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
