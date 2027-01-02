plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "pl.myatmos.remote"
    compileSdk = 34

    defaultConfig {
        applicationId = "pl.myatmos.remote"
        minSdk = 24
        targetSdk = 34
        versionCode = 24
        versionName = "4.0.0-virtual-71"
    }

    androidResources {
        noCompress += listOf("myatmos", "mp4", "m4a")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.webkit:webkit:1.11.0")
    implementation("androidx.media:media:1.7.0")
}
