// The Kotlin half of the core, as UniFFI writes it. The native half is packed by :shared for Android,
// and tests on a computer load the one that was built for that computer.
plugins {
    alias(libs.plugins.kotlin.jvm)
}

val bindings = rootDir.resolve("../../core/contrail-ffi/generated/kotlin")

kotlin {
    jvmToolchain(21)
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
        // Nobody edits these files, so nobody can act on what the compiler thinks of them.
        suppressWarnings = true
    }
    sourceSets["main"].kotlin.srcDir(bindings)
}

java {
    targetCompatibility = JavaVersion.VERSION_17
    sourceCompatibility = JavaVersion.VERSION_17
}

tasks.compileKotlin {
    val written = bindings.resolve("sh")
    doFirst {
        check(written.isDirectory) { "The core is not built yet. Run: core/build-bindings.sh android" }
    }
}

dependencies {
    // The same classes come as a jar for computers and as an aar for Android, so each app picks its own.
    compileOnly(libs.jna)
}
