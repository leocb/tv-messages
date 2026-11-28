plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
  id("org.jetbrains.kotlin.plugin.compose")
}

android {
  namespace = "dev.leocb.tvmsg"
  compileSdk = 35

  defaultConfig {
    applicationId = "dev.leocb.tvmsg"
    minSdk = 26
    targetSdk = 34
    versionCode = 1
    versionName = "0.1.0"
    buildConfigField("String", "RELAY_URL", "\"https://relay.msg.leobottaro.com\"")
    // Set per machine in ~/.gradle/gradle.properties or -PtvmsgSleepWebhook=...
    buildConfigField(
      "String",
      "HA_SLEEP_WEBHOOK",
      "\"${project.findProperty("tvmsgSleepWebhook") ?: ""}\"",
    )
  }

  buildTypes {
    release {
      isMinifyEnabled = false
    }
    debug {
      applicationIdSuffix = ".debug"
    }
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }

  kotlinOptions {
    jvmTarget = "17"
  }

  buildFeatures {
    compose = true
    buildConfig = true
  }

  packaging {
    resources.excludes += setOf("/META-INF/{AL2.0,LGPL2.1}")
  }
}

dependencies {
  val composeBom = platform("androidx.compose:compose-bom:2025.04.01")
  implementation(composeBom)
  androidTestImplementation(composeBom)

  implementation("androidx.core:core-ktx:1.15.0")
  implementation("androidx.activity:activity-compose:1.10.1")
  implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
  implementation("androidx.compose.ui:ui")
  implementation("androidx.compose.foundation:foundation")
  implementation("androidx.compose.material3:material3")

  implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
  implementation("androidx.media3:media3-exoplayer:1.6.1")
  implementation("com.google.zxing:core:3.5.3")

  testImplementation("junit:junit:4.13.2")
  testImplementation("org.json:json:20240303")
}