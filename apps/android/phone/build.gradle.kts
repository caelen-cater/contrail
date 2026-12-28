plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.compose.compiler)
}

android {
    namespace = "sh.contrail.phone"
    compileSdk {
        version = release(libs.versions.compileSdk.get().toInt()) { minorApiLevel = libs.versions.compileSdkMinor.get().toInt() }
    }
    buildToolsVersion = libs.versions.buildTools.get()
    ndkVersion = libs.versions.ndk.get()

    defaultConfig {
        applicationId = "sh.contrail.app"
        minSdk = libs.versions.minSdk.get().toInt()
        targetSdk = libs.versions.targetSdk.get().toInt()
        versionCode = 1
        versionName = "0.1.0"
        // The links of these servers open the app without a question. Every other server's open the browser, which offers the app.
        manifestPlaceholders["home"] = "contrail.sh"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    signingConfigs {
        // Whoever publishes the app has a key of their own, and says where it is in the environment.
        val store = providers.environmentVariable("CONTRAIL_KEYSTORE").orNull
        if (store != null) {
            create("own") {
                storeFile = file(store)
                storePassword = providers.environmentVariable("CONTRAIL_KEYSTORE_PASSWORD").get()
                keyAlias = providers.environmentVariable("CONTRAIL_KEY_ALIAS").getOrElse("contrail")
                keyPassword = providers.environmentVariable("CONTRAIL_KEY_PASSWORD").orElse(providers.environmentVariable("CONTRAIL_KEYSTORE_PASSWORD")).get()
            }
        }
    }
    buildTypes {
        release {
            // An app without a signature cannot be installed, so tests of this build take the key that every computer has.
            signingConfig = signingConfigs.findByName("own") ?: signingConfigs["debug"].takeIf { providers.gradleProperty("signForTests").isPresent }
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        }
    }
    splits {
        abi {
            // One file per processor, and one with all of them. WebRTC and the core are 10 MB for each.
            isEnable = true
            reset()
            include("arm64-v8a", "armeabi-v7a", "x86_64", "x86")
            isUniversalApk = true
        }
    }
    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            all {
                it.maxHeapSize = "2g"
                it.systemProperty("robolectric.graphicsMode", "NATIVE")
                it.systemProperty("robolectric.dependency.repo.url", "https://maven-central.storage-download.googleapis.com/maven2")
                // Pictures of every screen go here, for whoever changes how one looks.
                val pictures = layout.buildDirectory.dir("pictures").get().asFile
                val skies = rootDir.resolve("sky/build")
                it.systemProperty("contrail.pictures", pictures.path)
                it.outputs.dir(pictures).withPropertyName("pictures")
                it.systemProperty("contrail.skies", skies.path)
                it.inputs.files(fileTree(skies) { include("pictures*/*.png") }).withPropertyName("skies").withPathSensitivity(PathSensitivity.RELATIVE)
                // The core for this computer, which the service and the display need.
                val native = File(providers.environmentVariable("CARGO_TARGET_DIR").getOrElse(rootDir.resolve("../../target").path), "debug")
                it.systemProperty("jna.library.path", native.path)
                it.inputs.files(native.resolve(System.mapLibraryName("contrail_ffi"))).withPropertyName("core").withPathSensitivity(PathSensitivity.NONE)
                it.systemProperty("roborazzi.test.record", "true")
            }
        }
    }
    lint {
        abortOnError = true
        warningsAsErrors = true
        checkDependencies = true
        // Why the target is what it is stands in gradle/libs.versions.toml.
        disable += setOf("GradleDependency", "NewerVersionAvailable", "AndroidGradlePluginVersion", "OldTargetApi")
    }
}

kotlin {
    compilerOptions { jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17 }
}

dependencies {
    implementation(project(":shared"))
    implementation(libs.activity.compose)
    implementation(libs.camera.camera2)
    implementation(libs.camera.compose)
    implementation(libs.camera.lifecycle)
    implementation(libs.core.ktx)
    implementation(libs.coroutines.android)
    implementation(libs.zxing.core)

    // An empty page for tests to put a screen on.
    debugImplementation(libs.compose.ui.test.manifest)
    testImplementation(libs.compose.ui.test.junit4)
    testImplementation(libs.jna)
    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(libs.roborazzi.compose)
}
