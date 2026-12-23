package com.abdelghany.tazkeer.quran;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkInfo;
import android.os.Build;
import android.os.StatFs;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Native streaming offline Quran audio download manager.
 *
 * Storage architecture:
 * - Isolated strictly inside `filesDir/quran-audio/{reciterId}/{SSSAAA}.mp3`
 *   (NEVER touches `quran-pages` image storage).
 * - Streams directly from HTTPS to `.part` temporary files with 16KB buffers
 *   and atomically renames to `.mp3` only after verifying byte length > 512.
 * - Persists a JSON index (`filesDir/quran-audio/index.json`) safely across restarts.
 * - Supports bounded concurrency (3 workers), Wi-Fi-only policy, low-storage guard,
 *   pause, resume, cancel, retry failed files, and clean deletion per reciter/surah.
 */
public class QuranAudioDownloadManager {

    public interface ProgressListener {
        void onProgress(JSONObject payload);
    }

    private static final String ROOT_DIR_NAME = "quran-audio";
    private static final String INDEX_FILE_NAME = "index.json";
    private static final long MIN_FREE_BYTES = 40L * 1024L * 1024L; // 40 MB safety buffer
    private static final int MIN_VALID_AUDIO_BYTES = 512;
    private static final int WORKER_COUNT = 3;
    private static final int MAX_RETRIES = 3;

    private final Context appContext;
    private final File rootDir;
    private final File indexFile;
    private final Object indexLock = new Object();
    private final ExecutorService executor = Executors.newFixedThreadPool(WORKER_COUNT);
    private final ProgressListener listener;

    private JSONObject cachedIndex;

    // Active job state
    private volatile String activeJobId = null;
    private volatile String activeReciterId = null;
    private volatile String activeStatus = "idle"; // idle | downloading | paused | completed | error | cancelled
    private volatile String activeError = null;
    private volatile boolean wifiOnly = false;
    private final AtomicBoolean pauseRequested = new AtomicBoolean(false);
    private final AtomicBoolean cancelRequested = new AtomicBoolean(false);
    private final AtomicInteger totalFiles = new AtomicInteger(0);
    private final AtomicInteger completedFiles = new AtomicInteger(0);
    private final List<DownloadTaskItem> pendingQueue = Collections.synchronizedList(new ArrayList<>());
    private final List<DownloadTaskItem> failedQueue = Collections.synchronizedList(new ArrayList<>());
    private volatile long lastProgressEmitMs = 0L;

    public static class DownloadTaskItem {
        public final String reciterId;
        public final String fileName;
        public final String url;

        public DownloadTaskItem(String reciterId, String fileName, String url) {
            this.reciterId = reciterId;
            this.fileName = fileName;
            this.url = url;
        }
    }

    public QuranAudioDownloadManager(Context context, ProgressListener listener) {
        this.appContext = context.getApplicationContext();
        this.listener = listener;
        this.rootDir = new File(appContext.getFilesDir(), ROOT_DIR_NAME);
        if (!this.rootDir.exists()) {
            this.rootDir.mkdirs();
        }
        this.indexFile = new File(this.rootDir, INDEX_FILE_NAME);
        this.cachedIndex = loadIndexFromDisk();
    }

    private static String sanitizeId(String id) {
        if (id == null) return "default";
        return id.replaceAll("[^a-zA-Z0-9_-]", "");
    }

    private static boolean isValidFileName(String fileName) {
        return fileName != null && fileName.matches("^\\d{6}\\.mp3$");
    }

    private File getReciterDir(String reciterId) {
        File dir = new File(rootDir, sanitizeId(reciterId));
        if (!dir.exists()) {
            dir.mkdirs();
        }
        return dir;
    }

    public File getLocalAudioFile(String reciterId, String fileName) {
        if (!isValidFileName(fileName)) return null;
        File f = new File(getReciterDir(reciterId), fileName);
        return (f.exists() && f.length() > MIN_VALID_AUDIO_BYTES) ? f : null;
    }

    public JSONObject getStorageInfo() {
        JSONObject info = new JSONObject();
        try {
            StatFs stat = new StatFs(appContext.getFilesDir().getAbsolutePath());
            long availableBytes = stat.getAvailableBytes();
            long totalBytes = stat.getTotalBytes();
            long usedAudioBytes = computeDirectorySize(rootDir);

            info.put("availableBytes", availableBytes);
            info.put("totalBytes", totalBytes);
            info.put("usedAudioBytes", usedAudioBytes);
            info.put("isWifi", isOnWifi());
            info.put("isOnline", isNetworkAvailable());
        } catch (Exception ignored) {
        }
        return info;
    }

    private long computeDirectorySize(File dir) {
        if (dir == null || !dir.exists()) return 0L;
        long total = 0L;
        File[] children = dir.listFiles();
        if (children == null) return 0L;
        for (File child : children) {
            if (child.isDirectory()) {
                total += computeDirectorySize(child);
            } else {
                total += child.length();
            }
        }
        return total;
    }

    public boolean isNetworkAvailable() {
        try {
            ConnectivityManager cm = (ConnectivityManager) appContext.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Network network = cm.getActiveNetwork();
                if (network == null) return false;
                NetworkCapabilities caps = cm.getNetworkCapabilities(network);
                return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
            } else {
                NetworkInfo ni = cm.getActiveNetworkInfo();
                return ni != null && ni.isConnected();
            }
        } catch (Exception e) {
            return false;
        }
    }

    public boolean isOnWifi() {
        try {
            ConnectivityManager cm = (ConnectivityManager) appContext.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Network network = cm.getActiveNetwork();
                if (network == null) return false;
                NetworkCapabilities caps = cm.getNetworkCapabilities(network);
                return caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
            } else {
                NetworkInfo ni = cm.getActiveNetworkInfo();
                return ni != null && ni.isConnected() && ni.getType() == ConnectivityManager.TYPE_WIFI;
            }
        } catch (Exception e) {
            return false;
        }
    }

    public JSONObject getReciterIndex(String reciterId) {
        synchronized (indexLock) {
            String safeId = sanitizeId(reciterId);
            JSONObject recObj = cachedIndex.optJSONObject(safeId);
            if (recObj == null) return new JSONObject();
            try {
                return new JSONObject(recObj.toString());
            } catch (Exception e) {
                return new JSONObject();
            }
        }
    }

    public JSONObject getStatusSnapshot() {
        JSONObject snap = new JSONObject();
        try {
            snap.put("jobId", activeJobId != null ? activeJobId : "");
            snap.put("reciterId", activeReciterId != null ? activeReciterId : "");
            snap.put("status", activeStatus);
            snap.put("total", totalFiles.get());
            snap.put("completed", completedFiles.get());
            snap.put("failed", failedQueue.size());
            snap.put("error", activeError != null ? activeError : "");
        } catch (Exception ignored) {
        }
        return snap;
    }

    public synchronized void startDownload(String jobId, String reciterId, JSONArray items, boolean requireWifi) {
        this.activeJobId = jobId;
        this.activeReciterId = sanitizeId(reciterId);
        this.wifiOnly = requireWifi;
        this.pauseRequested.set(false);
        this.cancelRequested.set(false);
        this.activeError = null;
        this.pendingQueue.clear();
        this.failedQueue.clear();

        if (!isNetworkAvailable()) {
            this.activeStatus = "error";
            this.activeError = "لا يوجد اتصال بالإنترنت حالياً.";
            emitProgress(true);
            return;
        }
        if (requireWifi && !isOnWifi()) {
            this.activeStatus = "paused";
            this.activeError = "خيار التحميل عبر Wi-Fi فقط مفعّل.";
            emitProgress(true);
            return;
        }

        int total = items != null ? items.length() : 0;
        int alreadyDone = 0;

        for (int i = 0; i < total; i++) {
            JSONObject obj = items.optJSONObject(i);
            if (obj == null) continue;
            String fileName = obj.optString("fileName", "");
            String url = obj.optString("url", "");
            if (!isValidFileName(fileName) || !url.startsWith("https://")) continue;

            File existing = getLocalAudioFile(activeReciterId, fileName);
            if (existing != null) {
                alreadyDone++;
                recordDownloadedFile(activeReciterId, fileName, existing.length(), false);
            } else {
                pendingQueue.add(new DownloadTaskItem(activeReciterId, fileName, url));
            }
        }
        saveIndexToDisk();

        this.totalFiles.set(total);
        this.completedFiles.set(alreadyDone);

        if (pendingQueue.isEmpty()) {
            this.activeStatus = "completed";
            emitProgress(true);
            return;
        }

        this.activeStatus = "downloading";
        emitProgress(true);
        dispatchWorkers();
    }

    public void pauseDownload() {
        if ("downloading".equals(activeStatus)) {
            pauseRequested.set(true);
            activeStatus = "paused";
            emitProgress(true);
        }
    }

    public synchronized void resumeDownload() {
        if (!"paused".equals(activeStatus) && !"error".equals(activeStatus)) return;
        if (wifiOnly && !isOnWifi()) {
            activeError = "خيار التحميل عبر Wi-Fi فقط مفعّل.";
            emitProgress(true);
            return;
        }
        if (pendingQueue.isEmpty() && !failedQueue.isEmpty()) {
            pendingQueue.addAll(failedQueue);
            failedQueue.clear();
        }
        if (pendingQueue.isEmpty()) {
            activeStatus = "completed";
            emitProgress(true);
            return;
        }
        pauseRequested.set(false);
        cancelRequested.set(false);
        activeError = null;
        activeStatus = "downloading";
        emitProgress(true);
        dispatchWorkers();
    }

    public void cancelDownload() {
        cancelRequested.set(true);
        pauseRequested.set(false);
        pendingQueue.clear();
        failedQueue.clear();
        activeStatus = "cancelled";
        emitProgress(true);
    }

    public synchronized void retryFailed() {
        if (failedQueue.isEmpty()) return;
        pendingQueue.addAll(failedQueue);
        failedQueue.clear();
        pauseRequested.set(false);
        cancelRequested.set(false);
        activeError = null;
        activeStatus = "downloading";
        emitProgress(true);
        dispatchWorkers();
    }

    public boolean deleteReciterDownloads(String reciterId) {
        String safeId = sanitizeId(reciterId);
        if (safeId.equals(activeReciterId) && "downloading".equals(activeStatus)) {
            cancelDownload();
        }
        File dir = new File(rootDir, safeId);
        deleteRecursive(dir);
        synchronized (indexLock) {
            cachedIndex.remove(safeId);
            saveIndexToDisk();
        }
        return true;
    }

    public boolean deleteSurahDownloads(String reciterId, int surahNumber) {
        String safeId = sanitizeId(reciterId);
        String prefix = String.format(java.util.Locale.US, "%03d", surahNumber);
        File dir = new File(rootDir, safeId);
        if (dir.exists() && dir.isDirectory()) {
            File[] files = dir.listFiles();
            if (files != null) {
                for (File f : files) {
                    if (f.getName().startsWith(prefix)) {
                        f.delete();
                    }
                }
            }
        }
        synchronized (indexLock) {
            JSONObject recObj = cachedIndex.optJSONObject(safeId);
            if (recObj != null) {
                List<String> toRemove = new ArrayList<>();
                Iterator<String> keys = recObj.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    if (k.startsWith(prefix)) toRemove.add(k);
                }
                for (String k : toRemove) recObj.remove(k);
                saveIndexToDisk();
            }
        }
        return true;
    }

    private void dispatchWorkers() {
        final AtomicInteger activeWorkers = new AtomicInteger(WORKER_COUNT);
        for (int w = 0; w < WORKER_COUNT; w++) {
            executor.submit(() -> {
                try {
                    while (!pauseRequested.get() && !cancelRequested.get()) {
                        DownloadTaskItem task = popNextTask();
                        if (task == null) break;

                        if (wifiOnly && !isOnWifi()) {
                            pendingQueue.add(0, task);
                            pauseRequested.set(true);
                            activeStatus = "paused";
                            activeError = "تم إيقاف التحميل مؤقتاً لعدم توفر شبكة Wi-Fi.";
                            emitProgress(true);
                            break;
                        }

                        if (getFreeBytes() < MIN_FREE_BYTES) {
                            pendingQueue.add(0, task);
                            pauseRequested.set(true);
                            activeStatus = "error";
                            activeError = "المساحة التخزينية المتاحة غير كافية لإكمال التحميل.";
                            emitProgress(true);
                            break;
                        }

                        long savedSize = downloadSingleFileWithRetry(task);
                        if (savedSize > MIN_VALID_AUDIO_BYTES) {
                            recordDownloadedFile(task.reciterId, task.fileName, savedSize, true);
                            completedFiles.incrementAndGet();
                            emitProgress(false);
                        } else if (!pauseRequested.get() && !cancelRequested.get()) {
                            failedQueue.add(task);
                            emitProgress(false);
                        }
                    }
                } finally {
                    if (activeWorkers.decrementAndGet() == 0) {
                        saveIndexToDisk();
                        if (!pauseRequested.get() && !cancelRequested.get() && "downloading".equals(activeStatus)) {
                            if (failedQueue.isEmpty() && pendingQueue.isEmpty()) {
                                activeStatus = "completed";
                            } else if (!failedQueue.isEmpty()) {
                                activeStatus = "paused";
                                activeError = "تعذر تنزيل بعض الملفات؛ يمكنك إعادة المحاولة للملفات الفاشلة.";
                            }
                            emitProgress(true);
                        }
                    }
                }
            });
        }
    }

    private DownloadTaskItem popNextTask() {
        synchronized (pendingQueue) {
            if (pendingQueue.isEmpty()) return null;
            return pendingQueue.remove(0);
        }
    }

    private long getFreeBytes() {
        try {
            StatFs stat = new StatFs(appContext.getFilesDir().getAbsolutePath());
            return stat.getAvailableBytes();
        } catch (Exception e) {
            return Long.MAX_VALUE;
        }
    }

    private long downloadSingleFileWithRetry(DownloadTaskItem task) {
        File recDir = getReciterDir(task.reciterId);
        File target = new File(recDir, task.fileName);
        File part = new File(recDir, task.fileName + ".part");

        for (int attempt = 0; attempt < MAX_RETRIES; attempt++) {
            if (pauseRequested.get() || cancelRequested.get()) return -1L;
            HttpURLConnection conn = null;
            try {
                URL url = new URL(task.url);
                conn = (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(30000);
                conn.setInstanceFollowRedirects(true);
                conn.setRequestMethod("GET");

                int code = conn.getResponseCode();
                if (code != HttpURLConnection.HTTP_OK) {
                    throw new Exception("HTTP " + code);
                }

                long totalWritten = 0L;
                try (InputStream in = new BufferedInputStream(conn.getInputStream(), 16384);
                     FileOutputStream out = new FileOutputStream(part, false)) {
                    byte[] buffer = new byte[16384];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        if (pauseRequested.get() || cancelRequested.get()) {
                            part.delete();
                            return -1L;
                        }
                        out.write(buffer, 0, read);
                        totalWritten += read;
                    }
                    out.flush();
                }

                if (totalWritten > MIN_VALID_AUDIO_BYTES) {
                    if (target.exists()) target.delete();
                    if (part.renameTo(target)) {
                        return totalWritten;
                    }
                }
                part.delete();
            } catch (Exception ignored) {
                if (part.exists()) part.delete();
            } finally {
                if (conn != null) conn.disconnect();
            }

            try {
                Thread.sleep(700L * (attempt + 1));
            } catch (InterruptedException ie) {
                Thread.currentThread().interrupt();
                return -1L;
            }
        }
        return -1L;
    }

    private void recordDownloadedFile(String reciterId, String fileName, long size, boolean flushPeriodically) {
        synchronized (indexLock) {
            try {
                String safeId = sanitizeId(reciterId);
                JSONObject recObj = cachedIndex.optJSONObject(safeId);
                if (recObj == null) {
                    recObj = new JSONObject();
                    cachedIndex.put(safeId, recObj);
                }
                recObj.put(fileName, size);
                if (flushPeriodically && (completedFiles.get() % 10 == 0)) {
                    saveIndexToDisk();
                }
            } catch (Exception ignored) {
            }
        }
    }

    private JSONObject loadIndexFromDisk() {
        if (!indexFile.exists()) return new JSONObject();
        try (FileInputStream fis = new FileInputStream(indexFile)) {
            byte[] data = new byte[(int) indexFile.length()];
            int read = fis.read(data);
            if (read <= 0) return new JSONObject();
            return new JSONObject(new String(data, 0, read, StandardCharsets.UTF_8));
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private void saveIndexToDisk() {
        synchronized (indexLock) {
            File tmp = new File(rootDir, INDEX_FILE_NAME + ".tmp");
            try (FileOutputStream fos = new FileOutputStream(tmp, false)) {
                byte[] bytes = cachedIndex.toString().getBytes(StandardCharsets.UTF_8);
                fos.write(bytes);
                fos.flush();
                if (indexFile.exists()) indexFile.delete();
                tmp.renameTo(indexFile);
            } catch (Exception ignored) {
                if (tmp.exists()) tmp.delete();
            }
        }
    }

    private void deleteRecursive(File target) {
        if (target == null || !target.exists()) return;
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File child : children) deleteRecursive(child);
            }
        }
        target.delete();
    }

    private void emitProgress(boolean force) {
        if (listener == null) return;
        long now = System.currentTimeMillis();
        if (!force && (now - lastProgressEmitMs) < 350L) return;
        lastProgressEmitMs = now;
        listener.onProgress(getStatusSnapshot());
    }

    public void shutdown() {
        cancelRequested.set(true);
        executor.shutdownNow();
    }
}
