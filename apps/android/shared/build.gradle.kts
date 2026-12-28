import groovy.json.JsonSlurper

plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.compose.compiler)
}

val repository = rootDir.resolve("../..")

/** Turns design/tokens.json into Kotlin, so that nobody types a colour by hand. */
@CacheableTask
abstract class TokensTask : DefaultTask() {
    @get:InputFile
    @get:PathSensitive(PathSensitivity.NONE)
    abstract val tokens: RegularFileProperty

    @get:OutputDirectory
    abstract val out: DirectoryProperty

    @TaskAction
    fun write() {
        @Suppress("UNCHECKED_CAST")
        val groups = JsonSlurper().parse(tokens.get().asFile) as Map<String, Any>

        @Suppress("UNCHECKED_CAST")
        fun group(name: String) = groups.getValue(name) as Map<String, String>

        fun camel(name: String) = name.split('-').joinToString("") { it.replaceFirstChar(Char::uppercase) }.replaceFirstChar(Char::lowercase)

        fun colours(name: String, of: String, prefix: String = "") = buildString {
            appendLine("    object $name {")
            for ((key, value) in group(of)) {
                appendLine("        val $prefix${if (prefix.isEmpty()) camel(key) else camel(key).replaceFirstChar(Char::uppercase)} = Color(0xFF${value.removePrefix("#").uppercase()})")
            }
            appendLine("    }")
        }

        val motion = buildString {
            appendLine("    object Motion {")
            for ((key, value) in group("motion")) {
                val curve = Regex("""cubic-bezier\((.*)\)""").find(value)
                if (curve != null) {
                    val points = curve.groupValues[1].split(',').joinToString { "${it.trim().toFloat()}f" }
                    appendLine("        val ${camel(key)} = CubicBezierEasing($points)")
                } else {
                    appendLine("        const val ${camel(key)} = ${value.removeSuffix("ms").toInt()}")
                }
            }
            appendLine("    }")
        }

        // Only the sizes that a television uses are shares of its shorter side. The others are rem, which is 16 dp.
        val sizes = buildString {
            for ((name, of) in listOf("Type" to "type", "Space" to "space")) {
                appendLine("    object $name {")
                for ((key, value) in group(of)) {
                    val rem = Regex("""^([\d.]+)rem$""").find(value)
                    val share = Regex("""^([\d.]+)vmin$""").find(value)
                    val label = if (key[0].isDigit()) "space$key" else camel(key)
                    if (rem != null) appendLine("        val $label = ${rem.groupValues[1].toFloat() * 16}f.${if (of == "type") "sp" else "dp"}")
                    if (share != null) appendLine("        const val $label = ${share.groupValues[1].toFloat()}f")
                }
                appendLine("    }")
            }
        }

        val corners = buildString {
            appendLine("    object Radius {")
            for ((key, value) in group("radius")) appendLine("        val $key = ${value.removeSuffix("px").toInt()}.dp")
            appendLine("    }")
        }

        val file = out.get().file("sh/contrail/shared/design/Tokens.kt").asFile
        file.parentFile.mkdirs()
        file.writeText(
            """
            |// Made from design/tokens.json. Do not edit.
            |package sh.contrail.shared.design
            |
            |import androidx.compose.animation.core.CubicBezierEasing
            |import androidx.compose.ui.graphics.Color
            |import androidx.compose.ui.unit.dp
            |import androidx.compose.ui.unit.sp
            |
            |object Tokens {
            |${colours("Colour", "colour")}
            |${colours("Mark", "mark", "m")}
            |$motion
            |$sizes
            |$corners}
            |
            """.trimMargin(),
        )
    }
}

val tokens = tasks.register<TokensTask>("tokens") {
    tokens = repository.resolve("design/tokens.json")
    out = layout.buildDirectory.dir("generated/tokens")
}

androidComponents {
    onVariants { variant -> variant.sources.kotlin?.addGeneratedSourceDirectory(tokens, TokensTask::out) }
}

android {
    namespace = "sh.contrail.shared"
    compileSdk {
        version = release(libs.versions.compileSdk.get().toInt()) { minorApiLevel = libs.versions.compileSdkMinor.get().toInt() }
    }
    buildToolsVersion = libs.versions.buildTools.get()
    ndkVersion = libs.versions.ndk.get()

    defaultConfig {
        minSdk = libs.versions.minSdk.get().toInt()
        consumerProguardFiles("consumer-rules.pro")
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures { compose = true }
    sourceSets["main"].jniLibs.directories.add(repository.resolve("core/contrail-ffi/generated/android/jniLibs").path)
    lint {
        abortOnError = true
        warningsAsErrors = true
        checkDependencies = false
        // New versions are looked at when somebody has the time to try them, not when a build happens to run.
        disable += setOf("GradleDependency", "NewerVersionAvailable", "AndroidGradlePluginVersion")
    }
}

kotlin {
    compilerOptions { jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17 }
}

dependencies {
    api(project(":engine"))
    api(project(":sky"))
    api(platform(libs.compose.bom))
    api(libs.compose.foundation)
    api(libs.compose.ui)
    api(libs.lifecycle.runtime.compose)
    implementation(variantOf(libs.jna) { artifactType("aar") })
    implementation(libs.core.ktx)
    implementation(libs.coroutines.android)
    implementation(libs.media3.exoplayer)
    implementation(libs.media3.exoplayer.dash)
    implementation(libs.media3.exoplayer.hls)
    implementation(libs.media3.datasource.okhttp)
    implementation(libs.webrtc)

    testImplementation(libs.junit)
}
