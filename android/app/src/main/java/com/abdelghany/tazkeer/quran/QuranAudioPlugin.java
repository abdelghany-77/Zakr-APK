package com.abdelghany.tazkeer.quran;

import android.content.ComponentName;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;

import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.session.MediaController;
import androidx.media3.session.SessionToken;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.common.util.concurrent.ListenableFuture;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;

/**
 * Capacitor plugin bridging JavaScript to:
 * 1. AndroidX Media3 `QuranPlaybackService` via `MediaController`
 * 2. Native streaming `QuranAudioDownloadManager`
 *
 * Uses event-driven state listeners (`playbackState`, `downloadProgress`) and
 * only runs a gentle 500ms position updater while actively playing.
 */
@CapacitorPlugin(name = "QuranAudio")
public class QuranAudioPlugin extends Plugin {

    private ListenableFuture<MediaController> controllerFuture;
    private MediaController mediaController;
    private QuranAudioDownloadManager downloadManager;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private boolean progressTickerRunning = false;

    private final Runnable progressTicker = new Runnable() {
        @Override
        public void run() {
            if (!progressTickerRunning || mediaController == null) return;
            if (mediaController.isPlaying()) {
                emitPlaybackState("playing", null);
                mainHandler.postDelayed(this, 500L);
            } else {
                progressTickerRunning = false;
            }
        }
    };

    private final Player.Listener playerListener = new Player.Listener() {
        @Override
        public void onPlaybackStateChanged(int playbackState) {
            if (playbackState == Player.STATE_BUFFERING) {
                stopTicker();
                emitPlaybackState("buffering", null);
            } else if (playbackState == Player.STATE_READY) {
                if (mediaController != null && mediaController.isPlaying()) {
                    startTicker();
                    emitPlaybackState("playing", null);
                } else {
                    stopTicker();
                    emitPlaybackState("paused", null);
                }
            } else if (playbackState == Player.STATE_ENDED) {
                stopTicker();
                emitPlaybackState("ended", null);
            } else if (playbackState == Player.STATE_IDLE) {
                stopTicker();
                emitPlaybackState("paused", null);
            }
        }

        @Override
        public void onIsPlayingChanged(boolean isPlaying) {
            if (isPlaying) {
                startTicker();
                emitPlaybackState("playing", null);
            } else if (mediaController != null && mediaController.getPlaybackState() == Player.STATE_READY) {
                stopTicker();
                emitPlaybackState("paused", null);
            }
        }

        @Override
        public void onPlayerError(@NonNull PlaybackException error) {
            stopTicker();
            emitPlaybackState("error", "تعذر تشغيل التلاوة الصوتية (" + error.getErrorCodeName() + ")");
        }
    };

    private static JSObject toJSObject(JSONObject obj) {
        if (obj == null) return new JSObject();
        try {
            return JSObject.fromJSONObject(obj);
        } catch (org.json.JSONException e) {
            return new JSObject();
        }
    }

    @Override
    public void load() {
        super.load();
        downloadManager = new QuranAudioDownloadManager(getContext(), payload -> {
            notifyListeners("downloadProgress", toJSObject(payload));
        });
    }

    private void startTicker() {
        if (progressTickerRunning) return;
        progressTickerRunning = true;
        mainHandler.postDelayed(progressTicker, 500L);
    }

    private void stopTicker() {
        progressTickerRunning = false;
        mainHandler.removeCallbacks(progressTicker);
    }

    private void emitPlaybackState(String stateName, String errorMsg) {
        JSObject data = new JSObject();
        data.put("state", stateName);
        if (mediaController != null) {
            long posMs = Math.max(0L, mediaController.getCurrentPosition());
            long durMs = Math.max(0L, mediaController.getDuration());
            data.put("currentTime", posMs / 1000.0);
            data.put("duration", durMs > 0 && durMs < Long.MAX_VALUE ? durMs / 1000.0 : 0.0);
            data.put("isPlaying", mediaController.isPlaying());
        }
        if (errorMsg != null) {
            data.put("message", errorMsg);
        }
        notifyListeners("playbackState", data);
    }

    private void ensureController(Runnable onReady, PluginCall rejectCallOnFail) {
        mainHandler.post(() -> {
            if (mediaController != null && mediaController.isConnected()) {
                onReady.run();
                return;
            }
            try {
                SessionToken token = new SessionToken(
                        getContext(),
                        new ComponentName(getContext(), QuranPlaybackService.class)
                );
                controllerFuture = new MediaController.Builder(getContext(), token).buildAsync();
                controllerFuture.addListener(() -> {
                    try {
                        mediaController = controllerFuture.get();
                        mediaController.removeListener(playerListener);
                        mediaController.addListener(playerListener);
                        onReady.run();
                    } catch (Exception e) {
                        if (rejectCallOnFail != null) {
                            rejectCallOnFail.reject("Failed to connect MediaController", e);
                        }
                    }
                }, ContextCompat.getMainExecutor(getContext()));
            } catch (Exception e) {
                if (rejectCallOnFail != null) {
                    rejectCallOnFail.reject("MediaController init failed", e);
                }
            }
        });
    }

    // ── Playback Bridge Methods ───────────────────────────────────────────────

    @PluginMethod
    public void initializePlayer(PluginCall call) {
        ensureController(() -> {
            JSObject res = new JSObject();
            res.put("initialized", true);
            call.resolve(res);
        }, call);
    }

    @PluginMethod
    public void playVerse(PluginCall call) {
        final String url = call.getString("url", "");
        final boolean isLocalFile = Boolean.TRUE.equals(call.getBoolean("isLocalFile", false));
        final String title = call.getString("title", "القرآن الكريم");
        final String reciterName = call.getString("reciterName", "ذَكِّرْ");
        final float speed = call.getFloat("speed", 1.0f);

        if (url == null || url.isEmpty()) {
            call.reject("Missing audio url");
            return;
        }

        ensureController(() -> {
            try {
                Uri uri = isLocalFile ? Uri.fromFile(new File(url)) : Uri.parse(url);
                MediaMetadata metadata = new MediaMetadata.Builder()
                        .setTitle(title)
                        .setArtist(reciterName)
                        .setAlbumTitle("ذَكِّرْ — القرآن الكريم")
                        .build();

                MediaItem mediaItem = new MediaItem.Builder()
                        .setUri(uri)
                        .setMediaMetadata(metadata)
                        .build();

                mediaController.setMediaItem(mediaItem);
                float clampedSpeed = Math.max(0.75f, Math.min(1.5f, speed));
                mediaController.setPlaybackParameters(new PlaybackParameters(clampedSpeed, 1.0f));
                mediaController.prepare();
                mediaController.play();

                JSObject res = new JSObject();
                res.put("started", true);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("Failed to play verse", e);
            }
        }, call);
    }

    @PluginMethod
    public void play(PluginCall call) {
        ensureController(() -> {
            mediaController.play();
            call.resolve();
        }, call);
    }

    @PluginMethod
    public void pause(PluginCall call) {
        mainHandler.post(() -> {
            if (mediaController != null) {
                mediaController.pause();
            }
            stopTicker();
            call.resolve();
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        mainHandler.post(() -> {
            if (mediaController != null) {
                mediaController.stop();
            }
            stopTicker();
            call.resolve();
        });
    }

    @PluginMethod
    public void seek(PluginCall call) {
        final double posSec = call.getDouble("positionSeconds", 0.0);
        mainHandler.post(() -> {
            if (mediaController != null) {
                mediaController.seekTo(Math.max(0L, Math.round(posSec * 1000.0)));
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setPlaybackSpeed(PluginCall call) {
        final float speed = call.getFloat("speed", 1.0f);
        mainHandler.post(() -> {
            if (mediaController != null) {
                float clamped = Math.max(0.75f, Math.min(1.5f, speed));
                mediaController.setPlaybackParameters(new PlaybackParameters(clamped, 1.0f));
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void getPlaybackState(PluginCall call) {
        mainHandler.post(() -> {
            JSObject res = new JSObject();
            if (mediaController != null) {
                res.put("isPlaying", mediaController.isPlaying());
                res.put("currentTime", Math.max(0L, mediaController.getCurrentPosition()) / 1000.0);
                long dur = mediaController.getDuration();
                res.put("duration", dur > 0 && dur < Long.MAX_VALUE ? dur / 1000.0 : 0.0);
            } else {
                res.put("isPlaying", false);
                res.put("currentTime", 0.0);
                res.put("duration", 0.0);
            }
            call.resolve(res);
        });
    }

    @PluginMethod
    public void releasePlayer(PluginCall call) {
        mainHandler.post(() -> {
            stopTicker();
            if (mediaController != null) {
                mediaController.removeListener(playerListener);
                mediaController.stop();
            }
            if (controllerFuture != null) {
                MediaController.releaseFuture(controllerFuture);
                controllerFuture = null;
            }
            mediaController = null;
            call.resolve();
        });
    }

    // ── Offline Download Manager Bridge Methods ───────────────────────────────

    @PluginMethod
    public void getStorageInfo(PluginCall call) {
        JSONObject info = downloadManager.getStorageInfo();
        call.resolve(toJSObject(info));
    }

    @PluginMethod
    public void checkLocalFile(PluginCall call) {
        String reciterId = call.getString("reciterId", "");
        String fileName = call.getString("fileName", "");
        File localFile = downloadManager.getLocalAudioFile(reciterId, fileName);
        JSObject res = new JSObject();
        res.put("exists", localFile != null);
        if (localFile != null) {
            res.put("path", localFile.getAbsolutePath());
            res.put("size", localFile.length());
        }
        call.resolve(res);
    }

    @PluginMethod
    public void getReciterDownloadIndex(PluginCall call) {
        String reciterId = call.getString("reciterId", "");
        JSONObject idx = downloadManager.getReciterIndex(reciterId);
        JSObject res = new JSObject();
        res.put("reciterId", reciterId);
        res.put("files", toJSObject(idx));
        call.resolve(res);
    }

    @PluginMethod
    public void startDownload(PluginCall call) {
        String jobId = call.getString("jobId", "job_" + System.currentTimeMillis());
        String reciterId = call.getString("reciterId", "");
        boolean wifiOnly = Boolean.TRUE.equals(call.getBoolean("wifiOnly", false));
        JSArray items = call.getArray("items");
        JSONArray jsonItems = items != null ? items : new JSONArray();
        downloadManager.startDownload(jobId, reciterId, jsonItems, wifiOnly);
        call.resolve(toJSObject(downloadManager.getStatusSnapshot()));
    }

    @PluginMethod
    public void pauseDownload(PluginCall call) {
        downloadManager.pauseDownload();
        call.resolve(toJSObject(downloadManager.getStatusSnapshot()));
    }

    @PluginMethod
    public void resumeDownload(PluginCall call) {
        downloadManager.resumeDownload();
        call.resolve(toJSObject(downloadManager.getStatusSnapshot()));
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        downloadManager.cancelDownload();
        call.resolve(toJSObject(downloadManager.getStatusSnapshot()));
    }

    @PluginMethod
    public void retryFailed(PluginCall call) {
        downloadManager.retryFailed();
        call.resolve(toJSObject(downloadManager.getStatusSnapshot()));
    }

    @PluginMethod
    public void getDownloadStatus(PluginCall call) {
        call.resolve(toJSObject(downloadManager.getStatusSnapshot()));
    }

    @PluginMethod
    public void deleteReciterDownloads(PluginCall call) {
        String reciterId = call.getString("reciterId", "");
        boolean deleted = downloadManager.deleteReciterDownloads(reciterId);
        JSObject res = new JSObject();
        res.put("deleted", deleted);
        call.resolve(res);
    }

    @PluginMethod
    public void deleteSurahDownloads(PluginCall call) {
        String reciterId = call.getString("reciterId", "");
        int surah = call.getInt("surah", 0);
        boolean deleted = downloadManager.deleteSurahDownloads(reciterId, surah);
        JSObject res = new JSObject();
        res.put("deleted", deleted);
        call.resolve(res);
    }

    @Override
    protected void handleOnDestroy() {
        stopTicker();
        if (mediaController != null) {
            mediaController.removeListener(playerListener);
        }
        if (controllerFuture != null) {
            MediaController.releaseFuture(controllerFuture);
            controllerFuture = null;
        }
        if (downloadManager != null) {
            downloadManager.shutdown();
        }
        super.handleOnDestroy();
    }
}
