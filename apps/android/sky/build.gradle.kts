// The living sky of the home screen. It knows OpenGL ES 2 and nothing of Android, so that it can be
// painted on a computer without one: `./gradlew :sky:paint` writes pictures of it.
plugins {
    alias(libs.plugins.kotlin.jvm)
}

kotlin {
    jvmToolchain(21)
    compilerOptions { jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17 }
}

java {
    targetCompatibility = JavaVersion.VERSION_17
    sourceCompatibility = JavaVersion.VERSION_17
}

dependencies {
    testImplementation(libs.junit)
    testImplementation(libs.lwjgl)
    testImplementation(libs.lwjgl.egl)
    testImplementation(libs.lwjgl.opengles)
    testRuntimeOnly(variantOf(libs.lwjgl) { classifier("natives-linux") })
    testRuntimeOnly(variantOf(libs.lwjgl.opengles) { classifier("natives-linux") })
}

tasks.test {
    // Mesa draws without a display then.
    environment("EGL_PLATFORM", "surfaceless")
    testLogging { exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}

tasks.register<JavaExec>("paint") {
    group = "application"
    description = "Paints the sky at several hours and in several kinds of weather into build/pictures. Needs Mesa. -Psize=1080x2340 paints it for a phone."
    classpath = sourceSets["test"].runtimeClasspath
    mainClass = "sh.contrail.sky.PaintKt"
    val size = providers.gradleProperty("size").orNull
    args(layout.buildDirectory.dir(if (size == null) "pictures" else "pictures-$size").get().asFile.path)
    size?.let { systemProperty("size", it) }
    providers.gradleProperty("only").orNull?.let { args(it) }
    providers.gradleProperty("at").orNull?.let { args(it) }
    environment("EGL_PLATFORM", "surfaceless")
}
