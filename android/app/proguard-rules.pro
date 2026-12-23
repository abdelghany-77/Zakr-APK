# Add project specific ProGuard rules here.

# Capacitor core and plugin annotations
-keep class com.getcapacitor.** { *; }
-keep interface com.getcapacitor.** { *; }
-keep class * extends com.getcapacitor.Plugin { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.PluginMethod public *;
}

# Keep Tazkeer adhan and quran engine classes and fields
-keep class com.abdelghany.tazkeer.** { *; }
-keep class com.abdelghany.tazkeer.adhan.** { *; }
-keep class com.abdelghany.tazkeer.quran.** { *; }

# Keep AndroidX Media3 session/player classes used reflectively
-keep class androidx.media3.session.** { *; }
-keep class androidx.media3.exoplayer.** { *; }
