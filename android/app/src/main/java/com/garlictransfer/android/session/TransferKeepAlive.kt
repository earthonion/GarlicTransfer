package com.garlictransfer.android.session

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
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import com.garlictransfer.android.MainActivity
import com.garlictransfer.android.R

/**
 * Keeps a download from the PS5 going when the screen turns off or the app goes
 * to the background.
 *
 * The download itself still runs in the console screen's view model. While it
 * runs, this foreground service shows a notification (so Android keeps the app
 * alive) and holds a Wi-Fi lock and a CPU wake lock (so Wi-Fi power saving does
 * not cut the connection). The locks have a time limit and are released when
 * the session ends, fails or is closed.
 */
class TransferKeepAlive : Service() {

    companion object {
        private const val CHANNEL_ID = "transfers"
        private const val NOTIFICATION_ID = 1008
        private const val EXTRA_TEXT = "text"

        /** Starts (or updates) the notification and the locks. */
        fun start(context: Context, text: String) {
            val intent = Intent(context, TransferKeepAlive::class.java).putExtra(EXTRA_TEXT, text)
            runCatching { context.startForegroundService(intent) }
        }

        /** Releases the locks and removes the notification. */
        fun stop(context: Context) {
            runCatching { context.stopService(Intent(context, TransferKeepAlive::class.java)) }
        }
    }

    private val locks by lazy { TransferLocks(this, "transfer", broadcasts = true) }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val text = intent?.getStringExtra(EXTRA_TEXT) ?: getString(R.string.keepalive_text)
        startForegroundNotification(text)
        locks.acquire()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        locks.release()
        super.onDestroy()
    }

    private fun startForegroundNotification(text: String) {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, getString(R.string.notification_channel), NotificationManager.IMPORTANCE_LOW),
        )
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val notification: Notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_upload)
            .setContentTitle(getString(R.string.keepalive_title))
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .build()
        ServiceCompat.startForeground(
            this, NOTIFICATION_ID, notification,
            if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0,
        )
    }
}
