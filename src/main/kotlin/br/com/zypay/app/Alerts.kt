package br.com.zypay.app

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build

// Notificações de pagamentos na barra do celular. O texto vem da PWA (já validado pelo Policy.alert).
// Na tela de bloqueio aparece só "Zypay · Nova notificação": valores e nomes ficam ocultos até desbloquear.
object Alerts {
    private const val CHANNEL = "zypay-alerts"
    private var next = 100

    fun show(context: Context, alert: Policy.Alert): Boolean = runCatching {
        if (Build.VERSION.SDK_INT >= 33 &&
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
        val manager = context.getSystemService(NotificationManager::class.java) ?: return false
        if (!manager.areNotificationsEnabled()) return false
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Pagamentos e recebimentos",
            NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Transferências concluídas, PIX, contestações e avisos do Mercado."
            lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        })
        val open = PendingIntent.getActivity(context, 2,
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val hidden = Notification.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_notify_more)
            .setContentTitle("Zypay")
            .setContentText("Nova notificação")
            .build()
        val notification = Notification.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_notify_more)
            .setContentTitle(alert.title)
            .setContentText(alert.text)
            .setStyle(Notification.BigTextStyle().bigText(alert.text))
            .setContentIntent(open)
            .setAutoCancel(true)
            .setCategory(Notification.CATEGORY_STATUS)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(hidden)
            .build()
        // A mesma tag substitui a notificação anterior em vez de repetir.
        val id = if (alert.tag.isEmpty()) synchronized(this) { next++ } else 0
        manager.notify(alert.tag.ifEmpty { null }, id, notification)
        true
    }.getOrDefault(false)
}
