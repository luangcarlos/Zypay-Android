plugins {
    id("com.android.application") version "8.10.1"
    id("org.jetbrains.kotlin.android") version "2.0.21"
}

android {
    namespace = "br.com.zypay.app"
    compileSdk = 35
    defaultConfig {
        applicationId = "br.com.zypay.app"
        minSdk = 26
        targetSdk = 35
        versionCode = providers.gradleProperty("zyVersion").getOrElse(file("version.txt").readText().trim()).toInt()
        versionName = "1.0." + versionCode
    }
    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("generated/zyAssets"))
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".teste"
            isDebuggable = false
        }
    }
}
val prepareWeb by tasks.registering(Exec::class) {
    workingDir(projectDir)
    commandLine("node", "assets.mjs")
}
tasks.named("preBuild") { dependsOn(prepareWeb) }
