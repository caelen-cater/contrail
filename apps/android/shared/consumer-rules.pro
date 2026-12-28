# The core is reached by name, through JNA.
-dontwarn java.awt.**
-keep class com.sun.jna.** { *; }
-keep class sh.contrail.core.** { *; }

# WebRTC's native half calls these by name.
-keep class org.webrtc.** { *; }
