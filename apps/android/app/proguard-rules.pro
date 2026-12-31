# Keep JNA classes and interfaces for UniFFI reflection at runtime.
-keep class com.sun.jna.** { *; }
-keep class * implements com.sun.jna.** { *; }

# Keep UniFFI generated bindings and error classes.
-keep class com.chuckvlix.kaizenflow.core.** { *; }
