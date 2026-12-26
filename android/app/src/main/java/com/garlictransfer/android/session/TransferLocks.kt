package com.garlictransfer.android.session

import android.content.Context
import android.net.wifi.WifiManager
import android.os.Build
import android.os.PowerManager

/**
 * What a transfer holds so the phone does not cut it: the CPU, the Wi-Fi radio
 * at full speed and, for an upload or a pairing, the broadcast packets the PS5
 * sends to look for a source (many phones drop them to save power).
 */
class TransferLocks(private val context: Context, private val tag: String, private val broadcasts: Boolean = false) {
    private var wifiLock: WifiManager.WifiLock? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var multicastLock: WifiManager.MulticastLock? = null

    @Synchronized
    fun acquire() {
        val app = context.applicationContext
        val wifi = app.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        if (wifiLock == null) {
            wifiLock = wifi?.createWifiLock(wifiMode(Build.VERSION.SDK_INT), "GarlicTransfer:$tag")?.apply {
                setReferenceCounted(false)
                runCatching { acquire() }
            }
        }
        if (broadcasts && multicastLock == null) {
            multicastLock = wifi?.createMulticastLock("GarlicTransfer:$tag")?.apply {
                setReferenceCounted(false)
                runCatching { acquire() }
            }
        }
        if (wakeLock == null) {
            val power = app.getSystemService(Context.POWER_SERVICE) as? PowerManager
            wakeLock = power?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "GarlicTransfer:$tag")?.apply {
                setReferenceCounted(false)
                runCatching { acquire(MAX_HOLD_MS) }
            }
        }
    }

    @Synchronized
    fun release() {
        wifiLock?.let { lock -> runCatching { if (lock.isHeld) lock.release() } }
        multicastLock?.let { lock -> runCatching { if (lock.isHeld) lock.release() } }
        wakeLock?.let { lock -> runCatching { if (lock.isHeld) lock.release() } }
        wifiLock = null
        multicastLock = null
        wakeLock = null
    }

    companion object {
        private const val MAX_HOLD_MS = 2 * 60 * 60 * 1000L

        /**
         * The low latency mode only works with the screen on: until Android 14,
         * which replaces it by that mode anyway, the older one is the one that
         * keeps a transfer going with the screen off.
         */
        @Suppress("DEPRECATION")
        fun wifiMode(sdk: Int): Int =
            if (sdk >= 34) WifiManager.WIFI_MODE_FULL_LOW_LATENCY else WifiManager.WIFI_MODE_FULL_HIGH_PERF
    }
}
