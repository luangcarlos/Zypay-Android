package br.com.zypay.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

// Serviço em primeiro plano enquanto há sessão aberta: mantém o processo (e o WebView com a rede P2P,
// a mediação PIX e os assinantes em memória) vivo quando o aplicativo vai para segundo plano.
// Não executa lógica própria e não guarda dados; termina junto com a sessão ou pela ação "Encerrar".
class KeepAliveService : Service() {
    private var wake: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_EXIT) {
            exit?.invoke()
            stopSelf()
            return START_NOT_STICKY
        }
        val manager = getSystemService(NotificationManager::class.java)
        manager?.createNotificationChannel(NotificationChannel(CHANNEL, "Conexão em segundo plano",
            NotificationManager.IMPORTANCE_LOW).apply {
            description = "Mantém pagamentos e a rede P2P ativos com o Zypay fora da tela."
            setShowBadge(false)
        })
        val open = PendingIntent.getActivity(this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val close = PendingIntent.getService(this, 1, Intent(this, KeepAliveService::class.java).setAction(ACTION_EXIT),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val notification = Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_upload_done)
            .setContentTitle("Zypay ativo")
            .setContentText("Pagamentos e rede P2P seguem funcionando em segundo plano.")
            .setContentIntent(open)
            .setOngoing(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .addAction(Notification.Action.Builder(null, "Encerrar sessão", close).build())
            .build()
        if (Build.VERSION.SDK_INT >= 34) startForeground(ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        else startForeground(ID, notification)
        if (wake?.isHeld != true) {
            wake = getSystemService(PowerManager::class.java)
                ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Zypay:session")
                ?.apply { setReferenceCounted(false); acquire(Policy.WAKE_LIMIT_MS) }
        }
        // Se o sistema matar o processo, o WebView morre junto: não há o que reiniciar sozinho.
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        runCatching { if (wake?.isHeld == true) wake?.release() }
        wake = null
        super.onDestroy()
    }

    companion object {
        private const val CHANNEL = "zypay-background"
        private const val ID = 7
        private const val ACTION_EXIT = "br.com.zypay.app.EXIT"
        @Volatile var exit: (() -> Unit)? = null

        fun start(context: Context) = runCatching {
            context.startForegroundService(Intent(context, KeepAliveService::class.java))
        }.isSuccess

        fun stop(context: Context) {
            runCatching { context.stopService(Intent(context, KeepAliveService::class.java)) }
        }
    }
}
