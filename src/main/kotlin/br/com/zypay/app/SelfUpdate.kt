package br.com.zypay.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import java.io.File

// Instala o APK baixado pelo Updater usando o PackageInstaller do próprio Android.
// No Android 12 ou mais recente, com "Instalar apps desconhecidos" permitido para o Zypay, o sistema
// aceita que o aplicativo atualize a si mesmo sem tela de confirmação (USER_ACTION_NOT_REQUIRED).
// Antes do 12, ou se o sistema exigir, a confirmação aparece e o usuário só toca em "Atualizar".
// O Android recusa qualquer APK com outro nome de pacote ou outra chave de assinatura, então um
// arquivo trocado não substitui o aplicativo nem acessa os dados.
object SelfUpdate {
    private const val PREFS = "zy-update"
    private const val CHANNEL = "zypay-update"
    private const val ID = 8

    // Confirmação pendente devolvida pelo sistema; a Activity mostra "Instalar" e abre essa tela.
    @Volatile var confirm: Intent? = null
    @Volatile var listener: (() -> Unit)? = null

    fun dir(context: Context) = File(context.cacheDir, "updates")

    fun allowed(context: Context) = context.packageManager.canRequestPackageInstalls()

    // Sem toque nenhum: Android 12+ e permissão de instalar concedida ao Zypay.
    fun silent(context: Context) = Build.VERSION.SDK_INT >= 31 && allowed(context)

    fun permissionIntent(context: Context) =
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + context.packageName))

    fun clearNotice(context: Context) {
        runCatching { context.getSystemService(NotificationManager::class.java)?.cancel(ID) }
    }

    fun failed(context: Context) = prefs(context).getInt("failed", 0)

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    // Confere o arquivo antes de instalar: mesmo pacote e exatamente a versão anunciada no release.
    @Suppress("DEPRECATION")
    fun verify(context: Context, file: File, version: Int): Boolean = runCatching {
        val info = context.packageManager.getPackageArchiveInfo(file.path, 0) ?: return false
        val code = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
        info.packageName == context.packageName && code == version.toLong()
    }.getOrDefault(false)

    // relaunch: a instalação foi pedida pelo usuário com o app aberto; ao terminar, o app avisa para reabrir.
    fun install(context: Context, file: File, version: Int, relaunch: Boolean): Boolean = runCatching {
        val app = context.applicationContext
        if (!verify(app, file, version)) return false
        prefs(app).edit().putInt("installing", version).putBoolean("relaunch", relaunch).apply()
        val installer = app.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(app.packageName)
            setSize(file.length())
            if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
            if (Build.VERSION.SDK_INT >= 26) setInstallReason(PackageManager.INSTALL_REASON_USER)
        }
        val id = installer.createSession(params)
        try {
            installer.openSession(id).use { session ->
                file.inputStream().use { input ->
                    session.openWrite("Zypay.apk", 0, file.length()).use { out ->
                        input.copyTo(out, 65536)
                        session.fsync(out)
                    }
                }
                val status = PendingIntent.getBroadcast(app, version,
                    Intent(app, InstallReceiver::class.java).putExtra("version", version),
                    PendingIntent.FLAG_UPDATE_CURRENT or
                        (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0))
                session.commit(status.intentSender)
            }
        } catch (e: Exception) {
            runCatching { installer.abandonSession(id) }
            throw e
        }
        true
    }.getOrDefault(false)

    internal fun onStatus(context: Context, intent: Intent) {
        val version = intent.getIntExtra("version", 0)
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                listener?.invoke()
            }
            PackageInstaller.STATUS_SUCCESS -> {}
            PackageInstaller.STATUS_FAILURE_ABORTED -> { confirm = null; listener?.invoke() }
            else -> {
                // Não insiste na mesma versão (chave diferente, espaço, etc.); a próxima versão tenta de novo.
                confirm = null
                prefs(context).edit().putInt("failed", version).apply()
                dir(context).listFiles()?.forEach { it.delete() }
                listener?.invoke()
            }
        }
    }

    // Depois de atualizar, o Android encerra o processo. Este aviso leva de volta ao app.
    internal fun onReplaced(context: Context) {
        val p = prefs(context)
        val version = p.getInt("installing", 0)
        val relaunch = p.getBoolean("relaunch", false)
        p.edit().remove("installing").remove("relaunch").apply()
        dir(context).listFiles()?.forEach { it.delete() }
        if (version == 0) return
        val open = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        // O Android pode barrar a abertura vinda de segundo plano; por isso o aviso sai sempre.
        if (relaunch) runCatching { context.startActivity(open) }
        runCatching {
            val manager = context.getSystemService(NotificationManager::class.java) ?: return
            if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) return
            manager.createNotificationChannel(NotificationChannel(CHANNEL, "Atualizações", NotificationManager.IMPORTANCE_DEFAULT))
            manager.notify(ID, Notification.Builder(context, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("Zypay atualizado para 1.0.$version")
                .setContentText("Toque para abrir e manter pagamentos e a rede P2P ativos.")
                .setContentIntent(PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE))
                .setAutoCancel(true)
                .build())
        }
    }
}

class InstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = SelfUpdate.onStatus(context, intent)
}

class UpdatedReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) SelfUpdate.onReplaced(context)
    }
}
