package com.garlictransfer.android.root

import android.content.Context
import android.provider.Settings
import com.topjohnwu.superuser.Shell

/**
 * Who holds the PS5 ports opened by root.
 *
 * Opening them changes the phone (a lower port limit, or iptables rules) until
 * they are closed. What was changed is written down first, so the phone is put
 * back as it was even when Android ends the app in the middle of a transfer.
 * An upload and a pairing use the same ports: only one of them at a time.
 */
object PortLease {
    private const val PREFERENCES = "root_ports"
    private const val KEY_MODE = "mode"
    private const val KEY_FLOOR = "floor"
    private const val KEY_BOOT = "boot"

    private var holder: String? = null

    /** False when something else already uses the ports. */
    @Synchronized
    fun reserve(name: String): Boolean {
        if (holder != null) return false
        holder = name
        return true
    }

    @Synchronized
    fun free(name: String) {
        if (holder == name) holder = null
    }

    @Synchronized
    fun isFree(): Boolean = holder == null

    fun open(context: Context, log: (String) -> Unit): PortMode? {
        val floor = RootHelper.readPortFloor()
        // Written before the change: a crash right after still leaves a trace.
        preferences(context).edit()
            .putString(KEY_MODE, "OPENING").putInt(KEY_FLOOR, floor ?: DEFAULT_FLOOR).putInt(KEY_BOOT, bootCount(context))
            .commit()
        val mode = RootHelper.openPorts(log)
        if (mode == null) preferences(context).edit().clear().commit()
        else preferences(context).edit().putString(KEY_MODE, mode.name).commit()
        return mode
    }

    fun close(context: Context, mode: PortMode?) {
        if (mode == null) return
        RootHelper.closePorts(mode, floor = preferences(context).getInt(KEY_FLOOR, DEFAULT_FLOOR))
        preferences(context).edit().clear().commit()
    }

    /**
     * At start: puts back the ports a killed app left open. A restart of the
     * phone already did it, so root is not even asked then. Call off the main
     * thread. Returns true when something was put back.
     */
    fun cleanUp(context: Context): Boolean {
        val saved = preferences(context)
        val mode = saved.getString(KEY_MODE, null) ?: return false
        if (!isFree()) return false
        if (saved.getInt(KEY_BOOT, -1) != bootCount(context)) {
            saved.edit().clear().commit()
            return false
        }
        // The app had root for this: no new question in Magisk, KernelSU or APatch.
        if (!runCatching { Shell.getShell().isRoot }.getOrDefault(false)) return false
        val floor = saved.getInt(KEY_FLOOR, DEFAULT_FLOOR)
        if (mode != PortMode.REDIRECT.name) RootHelper.closePorts(PortMode.STOCK, floor)
        if (mode != PortMode.STOCK.name) RootHelper.closePorts(PortMode.REDIRECT, floor)
        saved.edit().clear().commit()
        return true
    }

    private fun preferences(context: Context) =
        context.applicationContext.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

    private fun bootCount(context: Context): Int =
        runCatching { Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT) }.getOrDefault(0)

    private const val DEFAULT_FLOOR = 1024
}
