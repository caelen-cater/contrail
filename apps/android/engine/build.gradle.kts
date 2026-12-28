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
