plugins {
  alias(libs.plugins.android.application)
}

android {
  namespace = "br.ufrpe.onde.circular"
  compileSdk = 35

  defaultConfig {
    applicationId = "br.ufrpe.onde.circular"
    minSdk = 24
    targetSdk = 35
    // CI passes the GitHub run number so every published APK can be installed over the previous one.
    versionCode = (System.getenv("ONDE_VERSION_CODE") ?: "1").toInt()
    versionName = System.getenv("ONDE_VERSION_NAME") ?: "1.2.0"
  }

  // Release signing comes from environment variables (GitHub Actions secrets) — never from the repository.
  val releaseKeystore = System.getenv("ONDE_KEYSTORE_PATH")?.let { file(it) }?.takeIf { it.exists() }
  signingConfigs {
    if (releaseKeystore != null) {
      create("release") {
        storeFile = releaseKeystore
        storePassword = System.getenv("ONDE_KEYSTORE_PASSWORD")
        keyAlias = System.getenv("ONDE_KEY_ALIAS")
        keyPassword = System.getenv("ONDE_KEY_PASSWORD")
      }
    }
  }

  buildTypes {
    debug {
      // Debug builds may talk to a plain-HTTP server on the local Wi-Fi (e.g. http://192.168.0.10:3456).
      manifestPlaceholders["usesCleartextTraffic"] = "true"
    }
    release {
      // Release builds only talk HTTPS.
      manifestPlaceholders["usesCleartextTraffic"] = "false"
      isMinifyEnabled = true
      isShrinkResources = true
      proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
      if (releaseKeystore != null) signingConfig = signingConfigs.getByName("release")
    }
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_21
    targetCompatibility = JavaVersion.VERSION_21
  }

  buildFeatures {
    aidl = false
    buildConfig = false
    shaders = false
  }

  packaging {
    resources {
      excludes += "/META-INF/{AL2.0,LGPL2.1}"
    }
  }
}

kotlin {
  jvmToolchain(21)
}

val syncWebAssets by tasks.registering(Sync::class) {
  from(rootProject.file("../public"))
  into(layout.projectDirectory.dir("src/main/assets"))
}

tasks.named("preBuild") {
  dependsOn(syncWebAssets)
}

dependencies {
  implementation(libs.androidx.core.ktx)
  implementation(libs.androidx.activity.ktx)
  implementation(libs.androidx.webkit)
}
