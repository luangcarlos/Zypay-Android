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
    // A chave de distribuição fica fora do repositório e entra só por variáveis de ambiente (ou segredos do CI).
    val releaseStore = providers.environmentVariable("ZY_KEYSTORE").orNull
    // Chave fixa da edição de testes publicada no GitHub. Sem ela, o Gradle usa a chave de depuração local,
    // e o APK não atualiza um aplicativo já instalado com outra chave.
    val testStore = providers.environmentVariable("ZY_TEST_KEYSTORE").orNull
    signingConfigs {
        if (testStore != null) create("teste") {
            storeFile = file(testStore)
            storePassword = providers.environmentVariable("ZY_TEST_KEYSTORE_PASSWORD").get()
            keyAlias = providers.environmentVariable("ZY_TEST_KEY_ALIAS").get()
            keyPassword = providers.environmentVariable("ZY_TEST_KEY_PASSWORD").get()
            enableV1Signing = false
            enableV2Signing = true
            enableV3Signing = true
        }
        if (releaseStore != null) create("release") {
            storeFile = file(releaseStore)
            storePassword = providers.environmentVariable("ZY_KEYSTORE_PASSWORD").get()
            keyAlias = providers.environmentVariable("ZY_KEY_ALIAS").get()
            keyPassword = providers.environmentVariable("ZY_KEY_PASSWORD").get()
            enableV1Signing = false
            enableV2Signing = true
            enableV3Signing = true
        }
    }
    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".teste"
            isDebuggable = false
            isJniDebuggable = false
            if (testStore != null) signingConfig = signingConfigs.getByName("teste")
        }
        getByName("release") {
            isDebuggable = false
            isJniDebuggable = false
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (releaseStore != null) signingConfig = signingConfigs.getByName("release")
        }
    }
    // Não embute no APK a lista de dependências assinada pelo Google (metadado desnecessário).
    dependenciesInfo {
        includeInApk = false
        includeInBundle = false
    }
    testOptions { unitTests.isReturnDefaultValues = false }
}
dependencies {
    testImplementation("junit:junit:4.13.2")
}
val prepareWeb by tasks.registering(Exec::class) {
    workingDir(projectDir)
    commandLine("node", "assets.mjs")
}
tasks.named("preBuild") { dependsOn(prepareWeb) }
