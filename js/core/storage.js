/**
 * ====================================================================
 * SafeStorage — Fault-Tolerant Storage Manager for ذَكِّرْ (Tazkeer)
 * ====================================================================
 * Provides a resilient, type-safe wrapper around window.localStorage
 * with in-memory fallback for Incognito/Private Browsing & QuotaExceededError.
 * 100% backward compatible with existing raw localStorage keys.
 */

(function (global) {
  "use strict";

  var BACKUP_SCHEMA_VERSION = 1;

  var isStorageAvailable = (function () {
    try {
      var testKey = "__tazkeer_probe__";
      window.localStorage.setItem(testKey, "1");
      window.localStorage.removeItem(testKey);
      return true;
    } catch (e) {
      console.warn("[SafeStorage] LocalStorage is unavailable or restricted. Using memory fallback.", e);
      return false;
    }
  })();

  var _memoryStore = new Map();

  var SafeStorage = {
    isAvailable: isStorageAvailable,

    /**
     * Retrieve a string value by key
     * @param {string} key
     * @param {*} [fallback=null]
     * @returns {string|*}
     */
    get: function (key, fallback) {
      if (fallback === undefined) fallback = null;
      if (!isStorageAvailable) {
        return _memoryStore.has(key) ? _memoryStore.get(key) : fallback;
      }
      try {
        var val = window.localStorage.getItem(key);
        return val !== null ? val : fallback;
      } catch (e) {
        console.warn('[SafeStorage] Failed to read key: "' + key + '"', e);
        return _memoryStore.has(key) ? _memoryStore.get(key) : fallback;
      }
    },

    /**
     * Save a string value by key
     * @param {string} key
     * @param {*} value
     * @returns {boolean} True if successfully stored in localStorage
     */
    set: function (key, value) {
      var strVal = String(value);
      if (!isStorageAvailable) {
        _memoryStore.set(key, strVal);
        return false;
      }
      try {
        window.localStorage.setItem(key, strVal);
        return true;
      } catch (e) {
        console.error('[SafeStorage] QuotaExceeded or write error for key: "' + key + '"', e);
        _memoryStore.set(key, strVal);
        return false;
      }
    },

    /**
     * Remove a key
     * @param {string} key
     */
    remove: function (key) {
      _memoryStore.delete(key);
      if (!isStorageAvailable) return;
      try {
        window.localStorage.removeItem(key);
      } catch (e) {
        console.warn('[SafeStorage] Failed to remove key: "' + key + '"', e);
      }
    },

    /**
     * Retrieve and parse JSON
     * @param {string} key
     * @param {*} [fallback=null]
     * @returns {*}
     */
    getJSON: function (key, fallback) {
      if (fallback === undefined) fallback = null;
      var raw = this.get(key, null);
      if (raw === null || raw === undefined) return fallback;
      try {
        return JSON.parse(raw);
      } catch (e) {
        console.warn('[SafeStorage] Failed to parse JSON for key: "' + key + '"', e);
        return fallback;
      }
    },

    /**
     * Serialize and save JSON
     * @param {string} key
     * @param {*} value
     * @returns {boolean}
     */
    setJSON: function (key, value) {
      try {
        var serialized = JSON.stringify(value);
        return this.set(key, serialized);
      } catch (e) {
        console.error('[SafeStorage] Failed to serialize JSON for key: "' + key + '"', e);
        return false;
      }
    },

    /**
     * Export all key-values matching an optional prefix (for user backup)
     * @param {string} [prefix="tazkeer"]
     * @returns {Object}
     */
    exportAll: function (prefix) {
      var dump = {};
      try {
        for (var i = 0; i < window.localStorage.length; i++) {
          var k = window.localStorage.key(i);
          if (!prefix || k.indexOf(prefix) === 0 || k === "activeTab" || k === "theme" || k === "prayerLocation") {
            dump[k] = this.get(k);
          }
        }
      } catch (e) {
        console.warn("[SafeStorage] Error exporting data:", e);
      }
      return dump;
    }
  };

  global.SafeStorage = SafeStorage;
  global.safeStorage = SafeStorage;

  /**
   * Export all user progress and preferences as a downloadable JSON file
   */
  global.exportUserData = async function () {
    try {
      var data = {};
      // 1. Export all persistent keys from localStorage
      if (window.localStorage && window.localStorage.length > 0) {
        for (var i = 0; i < window.localStorage.length; i++) {
          var key = window.localStorage.key(i);
          if (key && key !== "keys" && key !== "__tazkeer_probe__") {
            data[key] = window.localStorage.getItem(key);
          }
        }
      }
      // 2. Also export from in-memory fallback store if present
      if (_memoryStore && _memoryStore.size > 0) {
        _memoryStore.forEach(function (val, key) {
          if (!data[key] && key !== "keys" && key !== "__tazkeer_probe__") {
            data[key] = val;
          }
        });
      }

      var payload = {
        app: "tazkeer",
        type: "tazkeer-progress-backup",
        version: BACKUP_SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        keys: data,
      };
      var fileName = "tazkeer-backup-" + new Date().toISOString().slice(0, 10) + ".json";
      var json = JSON.stringify(payload, null, 2);
      var capacitor = global.Capacitor;
      var nativePlugins = capacitor && capacitor.Plugins;

      if (
        capacitor &&
        typeof capacitor.isNativePlatform === "function" &&
        capacitor.isNativePlatform() &&
        nativePlugins &&
        nativePlugins.Filesystem &&
        nativePlugins.Share
      ) {
        var savedFile = await nativePlugins.Filesystem.writeFile({
          path: fileName,
          data: json,
          directory: "DOCUMENTS",
          encoding: "utf8",
          recursive: true,
        });
        await nativePlugins.Share.share({
          title: "نسخة احتياطية من إنجازات ذَكِّرْ",
          text: "ملف النسخة الاحتياطية لإنجازات وبيانات ذَكِّرْ",
          url: savedFile.uri,
          dialogTitle: "حفظ النسخة الاحتياطية",
        });
        if (typeof global.showNotification === "function") {
          global.showNotification("تم تجهيز النسخة الاحتياطية للمشاركة أو الحفظ 📁");
        }
        return;
      }

      var blob = new Blob([json], {
        type: "application/json;charset=utf-8",
      });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      if (typeof global.showNotification === "function") {
        global.showNotification("تم تصدير الإنجازات والبيانات بنجاح 📁");
      }
    } catch (err) {
      console.error("[SafeStorage] Export error:", err);
      if (global.AppDialog && typeof global.AppDialog.alert === "function") {
        global.AppDialog.alert({
          title: "تعذر التصدير",
          message: "تعذر تصدير النسخة الاحتياطية: " + (err && err.message ? err.message : "خطأ غير متوقع")
        });
      } else if (typeof global.showNotification === "function") {
        global.showNotification("تعذر تصدير النسخة الاحتياطية", "error");
      }
    }
  };

  /**
   * Trigger the hidden file input for JSON import
   */
  global.triggerImportData = function () {
    var input = document.getElementById("importJsonInput");
    if (input) {
      input.value = "";
      input.click();
    }
  };

  /**
   * Import and restore data from an uploaded JSON file
   */
  global.importUserData = function (event) {
    var input = event.target;
    var file = input && input.files && input.files[0];
    if (!file) return;

    var reader = new FileReader();
    reader.onerror = function (err) {
      console.error("[SafeStorage] FileReader error:", err);
      if (global.AppDialog && typeof global.AppDialog.alert === "function") {
        global.AppDialog.alert({
          title: "تعذر قراءة الملف",
          message: "تعذر قراءة الملف المختار. يرجى المحاولة مرة أخرى."
        });
      } else if (typeof global.showNotification === "function") {
        global.showNotification("تعذر قراءة الملف المختار", "error");
      }
      if (input) input.value = "";
    };

    reader.onload = function (e) {
      try {
        var rawText = e.target.result;
        if (!rawText || !rawText.trim()) {
          throw new Error("الملف فارغ أو تالف");
        }
        // Strip BOM if present
        if (rawText.charCodeAt(0) === 0xfeff) {
          rawText = rawText.slice(1);
        }

        var data = JSON.parse(rawText);
        if (typeof data !== "object" || data === null || Array.isArray(data)) {
          throw new Error("تنسيق الملف غير صالح");
        }

        var hasEnvelope =
          data.type !== undefined ||
          data.version !== undefined ||
          data.app !== undefined ||
          data.exportedAt !== undefined;
        if (hasEnvelope) {
          if (
            data.type !== "tazkeer-progress-backup" ||
            data.version !== BACKUP_SCHEMA_VERSION ||
            typeof data.keys !== "object" ||
            data.keys === null ||
            Array.isArray(data.keys)
          ) {
            throw new Error("إصدار أو نوع النسخة الاحتياطية غير مدعوم");
          }
        }

        // Unwrap potential root wrapper objects (e.g. { keys: {...} }, { payload: {...} }, { backup: {...} }, { tazkeer: {...} }, { data: {...} })
        if (data.keys && typeof data.keys === "object" && !Array.isArray(data.keys)) {
          data = data.keys;
        } else if (data.payload && typeof data.payload === "object" && !Array.isArray(data.payload)) {
          data = data.payload.keys && typeof data.payload.keys === "object" ? data.payload.keys : data.payload;
        } else if (data.backup && typeof data.backup === "object" && !Array.isArray(data.backup)) {
          data = data.backup.keys && typeof data.backup.keys === "object" ? data.backup.keys : data.backup;
        } else if (data.tazkeer && typeof data.tazkeer === "object" && !Array.isArray(data.tazkeer)) {
          data = data.tazkeer.keys && typeof data.tazkeer.keys === "object" ? data.tazkeer.keys : data.tazkeer;
        } else if (data.storage && typeof data.storage === "object" && !Array.isArray(data.storage)) {
          data = data.storage;
        } else if (data.data && typeof data.data === "object" && !Array.isArray(data.data) && !data.dailyProgress && !data.activeTab && !data.tazkeer_khatmah) {
          data = data.data.keys && typeof data.data.keys === "object" ? data.data.keys : data.data;
        }

        if (typeof data !== "object" || data === null || Array.isArray(data)) {
          throw new Error("لا توجد بيانات قابلة للاستعادة");
        }

        var entries = [];
        Object.keys(data).forEach(function (key) {
          var val = data[key];
          if (!key || val === null || val === undefined) return;
          var strVal = typeof val === "string" ? val : JSON.stringify(val);
          if (typeof strVal !== "string") {
            throw new Error('قيمة غير صالحة للمفتاح "' + key + '"');
          }
          entries.push({ key: key, value: strVal });
        });

        if (entries.length === 0) {
          throw new Error("لم يتم العثور على بيانات صالحة في الملف المختار");
        }

        if (!isStorageAvailable) {
          throw new Error("التخزين الدائم غير متاح؛ لم يتم تعديل بياناتك");
        }

        var previous = {};
        entries.forEach(function (entry) {
          previous[entry.key] = window.localStorage.getItem(entry.key);
        });

        try {
          entries.forEach(function (entry) {
            window.localStorage.setItem(entry.key, entry.value);
          });
        } catch (writeErr) {
          entries.forEach(function (entry) {
            try {
              if (previous[entry.key] === null) {
                window.localStorage.removeItem(entry.key);
              } else {
                window.localStorage.setItem(entry.key, previous[entry.key]);
              }
            } catch (rollbackErr) {
              console.error("[SafeStorage] Backup rollback failed:", rollbackErr);
            }
          });
          throw new Error("تعذر حفظ النسخة كاملة؛ تم التراجع عن الاستعادة");
        }

        entries.forEach(function (entry) {
          _memoryStore.set(entry.key, entry.value);
        });

        // Clean up any stray "keys" entry that was previously incorrectly saved.
        try {
          window.localStorage.removeItem("keys");
          _memoryStore.delete("keys");
        } catch (cleanupErr) {
          console.warn("[SafeStorage] Could not remove legacy keys entry:", cleanupErr);
        }

        var count = entries.length;

        // Instantly refresh in-memory state across active application modules
        if (typeof global.refreshAllUserData === "function") {
          global.refreshAllUserData();
        } else {
          try {
            if (typeof global.loadProgress === "function") global.loadProgress();
            if (typeof global.checkDailyProgress === "function") global.checkDailyProgress();
            if (typeof global.updateStatsDashboard === "function") global.updateStatsDashboard();
            if (typeof global.updateWeeklyChart === "function") global.updateWeeklyChart();
            if (typeof global.updateProfileTab === "function") global.updateProfileTab();
            if (typeof global.loadKhatmahState === "function") global.loadKhatmahState();
            if (global.TazkeerQuranPlanner && typeof global.TazkeerQuranPlanner.reloadFromStorage === "function") {
              global.TazkeerQuranPlanner.reloadFromStorage();
            }
          } catch (stErr) {
            console.warn("[SafeStorage] Live state refresh error:", stErr);
          }
        }

        var countText =
          global.TazkeerUtils && typeof global.TazkeerUtils.formatArabicCount === "function"
            ? global.TazkeerUtils.formatArabicCount(count, "item")
            : count + " عناصر";
        var successMsg = "تمت استعادة " + countText + " بنجاح! جارٍ التحديث...";

        if (typeof global.showNotification === "function") {
          global.showNotification(successMsg);
        } else if (typeof global.showEnhancedNotification === "function") {
          global.showEnhancedNotification(successMsg, "success", 3000);
        }

        setTimeout(function () {
          window.location.reload();
        }, 800);
      } catch (err) {
        console.error("[SafeStorage] Import error:", err);
        var errMsg =
          "فشل استيراد الملف: " +
          (err && err.message ? err.message : "يرجى التأكد من اختيار ملف نسخة احتياطية صالح لتطبيق ذَكِّرْ.");
        if (global.AppDialog && typeof global.AppDialog.alert === "function") {
          global.AppDialog.alert({
            title: "تعذر الاستيراد",
            message: errMsg
          });
        } else if (typeof global.showNotification === "function") {
          global.showNotification(errMsg, "error");
        }
      } finally {
        if (input) input.value = "";
      }
    };
    reader.readAsText(file);
  };
})(typeof window !== "undefined" ? window : this);
