import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// The signing key is never in this repository. Phones only accept an update signed with the same key.
val key = Properties().apply { rootProject.file("signing/key.properties").takeIf { it.exists() }?.inputStream()?.use(::load) }

android {
    namespace = "com.coaltms.app"
    compileSdk = 35
    defaultConfig {
        applicationId = "com.coaltms.app"
        minSdk = 24
        targetSdk = 35
        versionCode = 3
        versionName = "1.2"
        buildConfigField("boolean", "TRIAL", "false")
    }
    signingConfigs {
        if (key.isNotEmpty()) create("office") {
            storeFile = rootProject.file("signing/" + key.getProperty("file"))
            storePassword = key.getProperty("password")
            keyAlias = key.getProperty("alias")
            keyPassword = key.getProperty("password")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.findByName("office")
        }
        // Exactly the release app, but the emulator test may look inside its web page. Never give this one to people.
        create("trial") {
            initWith(getByName("release"))
            applicationIdSuffix = ".trial"
            signingConfig = signingConfigs.getByName("debug")
            buildConfigField("boolean", "TRIAL", "true")
        }
    }
    buildFeatures { buildConfig = true }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    lint { warningsAsErrors = true; abortOnError = true; disable += setOf("GradleDependency", "AndroidGradlePluginVersion", "OldTargetApi", "NewerVersionAvailable") }
}
kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.webkit:webkit:1.12.1")
    testImplementation("junit:junit:4.13.2")
}
