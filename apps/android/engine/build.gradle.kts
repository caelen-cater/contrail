plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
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
    api(project(":core"))
    api(libs.coroutines.core)
    api(libs.okhttp)
    implementation(libs.serialization.json)
    implementation(libs.zxing.core)
    compileOnly(libs.jna)

    testImplementation(libs.jna)
    testImplementation(libs.junit)
}

/** Where cargo put the core for this computer. */
val native = providers.environmentVariable("CARGO_TARGET_DIR").map(::File)
    .orElse(rootDir.resolve("../../target")).map { it.resolve("debug") }

tasks.test {
    useJUnit()
    systemProperty("jna.library.path", native.get().path)
    // Another core behind the same bindings has to be tested again.
    inputs.files(native.map { it.resolve(System.mapLibraryName("contrail_ffi")) }).withPropertyName("core").withPathSensitivity(PathSensitivity.NONE)
    testLogging { exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}

tasks.register<JavaExec>("headless") {
    group = "application"
    description = "Runs the receiver without its screens, for the conformance suite: -Pserver=http://192.168.1.5:8080"
    classpath = sourceSets["test"].runtimeClasspath
    mainClass = "sh.contrail.engine.HeadlessKt"
    args(temporaryDir.path, providers.gradleProperty("server").getOrElse("contrail.sh"))
    systemProperty("jna.library.path", native.get().path)
}

/** The phone's way of sending as a program, for the end-to-end tests: `CONTRAIL_SEND=apps/android/engine/build/send`. */
tasks.register("send") {
    group = "application"
    description = "Writes the script engine/build/send, which starts the phone's way of sending without the phone"
    dependsOn(tasks.testClasses)
    val classpath = sourceSets["test"].runtimeClasspath
    val script = layout.buildDirectory.file("send")
    val library = native
    inputs.files(classpath)
    outputs.file(script)
    doLast {
        script.get().asFile.apply {
            writeText("#!/bin/sh\nexec java -Djna.library.path='${library.get().path}' -cp '${classpath.asPath}' sh.contrail.engine.sending.SendKt \"\$@\"\n")
            setExecutable(true)
        }
    }
}
