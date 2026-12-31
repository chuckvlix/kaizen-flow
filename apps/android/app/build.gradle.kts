import java.io.File
import java.util.Properties
import org.gradle.api.DefaultTask
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.tasks.InputDirectory
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction

plugins {
    alias(libs.plugins.androidApplication)
    alias(libs.plugins.composeCompiler)
}

abstract class CopySharedFontsTask : DefaultTask() {
    @get:InputDirectory
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val fontsDir: DirectoryProperty

    @get:OutputDirectory
    abstract val outputDir: DirectoryProperty

    @TaskAction
    fun copyFonts() {
        val targetFontDir = outputDir.get().asFile.resolve("font")
        targetFontDir.deleteRecursively()
        targetFontDir.mkdirs()

        val mapping = mapOf(
            "PlusJakartaSans.ttf" to "plus_jakarta_sans.ttf",
            "Inter.ttf" to "inter.ttf",
            "JetBrainsMono.ttf" to "jetbrains_mono.ttf",
        )
        val sourceRoot = fontsDir.get().asFile
        for ((srcName, dstName) in mapping) {
            val src = sourceRoot.resolve(srcName)
            check(src.isFile) { "Missing shared font: ${src.absolutePath}" }
            src.copyTo(targetFontDir.resolve(dstName), overwrite = true)
        }
    }
}

fun loadKeyValueFile(file: File): Map<String, String> {
    if (!file.isFile) return emptyMap()
    val result = mutableMapOf<String, String>()
    file.forEachLine { rawLine ->
        val line = rawLine.trim()
        if (line.isEmpty() || line.startsWith("#")) return@forEachLine
        val idx = line.indexOf('=')
        if (idx <= 0) return@forEachLine
        val key = line.substring(0, idx).trim()
        var value = line.substring(idx + 1).trim()
        if ((value.startsWith("\"") && value.endsWith("\"")) ||
            (value.startsWith("'") && value.endsWith("'"))
        ) {
            value = value.substring(1, value.length - 1)
        }
        result[key] = value
    }
    return result
}

val localPropsFile = rootProject.file("local.properties")
val localProps = Properties().apply {
    if (localPropsFile.isFile) {
        localPropsFile.inputStream().use(::load)
    }
}
val envLocalMap = loadKeyValueFile(rootProject.file("../../.env.local"))

fun resolveConfigValue(key: String): String {
    val fromGradle = providers.gradleProperty(key).orNull
    if (!fromGradle.isNullOrBlank()) return fromGradle.trim()
    val fromLocal = localProps.getProperty(key)
    if (!fromLocal.isNullOrBlank()) return fromLocal.trim()
    val fromEnvLocal = envLocalMap[key] ?: envLocalMap["VITE_$key"]
    return fromEnvLocal?.trim().orEmpty()
}

fun escapeBuildConfigString(value: String): String =
    "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

val supabaseUrl = resolveConfigValue("SUPABASE_URL")
val supabaseKey = resolveConfigValue("SUPABASE_KEY")

android {
    namespace = "com.chuckvlix.kaizenflow"
    compileSdk {
        version = release(37) {
            minorApiLevel = 2
        }
    }

    defaultConfig {
        applicationId = "com.chuckvlix.kaizenflow"
        minSdk = 26
        targetSdk = 36
        versionCode = 4
        versionName = "4.0.0"

        buildConfigField("String", "SUPABASE_URL", escapeBuildConfigString(supabaseUrl))
        buildConfigField("String", "SUPABASE_KEY", escapeBuildConfigString(supabaseKey))
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    sourceSets["main"].assets.directories.add(rootProject.file("../../shared/strings").absolutePath)
}

androidComponents {
    onVariants { variant ->
        val taskName = "copySharedFonts${variant.name.replaceFirstChar { it.uppercase() }}"
        val copyTask = tasks.register<CopySharedFontsTask>(taskName) {
            fontsDir.set(rootProject.file("../../shared/assets/fonts"))
        }
        variant.sources.res?.addGeneratedSourceDirectory(
            copyTask,
            CopySharedFontsTask::outputDir,
        )
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.work.runtime.ktx)
    implementation(libs.kotlinx.coroutines.android)

    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.material.icons.extended)

    // UniFFI Kotlin runtime dependency packaged as AAR for Android native libs.
    implementation("${libs.jna.aar.get()}@aar")

    testImplementation(libs.junit)
}
