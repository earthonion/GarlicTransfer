package com.garlictransfer.android.root

import android.content.Context
import android.content.pm.PackageManager
import com.topjohnwu.superuser.Shell
import java.io.File
import java.util.concurrent.TimeUnit
import java.net.DatagramSocket
import java.net.InetSocketAddress
import java.net.ServerSocket

/**
 * The upload path binds TCP 1004/1005 and UDP 1006. Ports below
 * /proc/sys/net/ipv4/ip_unprivileged_port_start (1024 on stock kernels) are privileged,
 * so on most devices upload needs root; some kernels (and emulators) allow low ports directly.
 */
object Ports {
    const val COMMAND_PORT = 1004
    const val DATA_PORT = 1005
    const val DISCOVERY_PORT = 1006
    const val HIGHEST_NEEDED = DISCOVERY_PORT

    fun unprivilegedPortStart(): Int? = runCatching {
        File("/proc/sys/net/ipv4/ip_unprivileged_port_start").readText().trim().toInt()
    }.getOrNull()

    /** True when the needed ports are privileged for this app (root required to bind them). */
    fun lowPortsBlocked(): Boolean {
        // SELinux denies untrusted apps the /proc sysctl read, so fall back to a trial bind.
        unprivilegedPortStart()?.let { return it > HIGHEST_NEEDED }
        return !probeLowPorts()
    }

    private fun probeLowPorts(): Boolean {
        return try {
            ServerSocket().use { it.bind(InetSocketAddress(COMMAND_PORT)) }
            ServerSocket().use { it.bind(InetSocketAddress(DATA_PORT)) }
            DatagramSocket(null).use { it.bind(InetSocketAddress(DISCOVERY_PORT)) }
            true
        } catch (failure: Exception) {
            val message = failure.message ?: return false
            // EADDRINUSE means the kernel allows the port (often our own server holding it).
            message.contains("EADDRINUSE") || message.contains("Address already in use")
        }
    }
}

/** Root as the app sees it: no su at all, su present but not granted to the app yet, or granted. */
enum class RootState { NONE, NOT_GRANTED, GRANTED }

/** The root manager installed, as far as the app can see it (Magisk can hide under another name). */
enum class RootManager(val label: String, val packages: List<String>, val prompts: Boolean) {
    MAGISK("Magisk", listOf("com.topjohnwu.magisk", "io.github.vvb2060.magisk", "io.github.huskydg.magisk"), prompts = true),
    KERNELSU("KernelSU", listOf("me.weishu.kernelsu", "com.rifsxd.ksunext", "com.sukisu.ultra"), prompts = false),
    APATCH("APatch", listOf("me.bmax.apatch"), prompts = false),
    ;

    companion object {
        fun installed(context: Context): RootManager? = entries.firstOrNull { manager ->
            manager.packages.any { name ->
                runCatching { context.packageManager.getPackageInfo(name, 0); true }
                    .getOrElse { it !is PackageManager.NameNotFoundException && false }
            }
        }
    }
}

/** How the PS5 ports were opened: the stock ports, or high ports that root redirects to them. */
enum class PortMode { STOCK, REDIRECT }

object RootHelper {
    // Where Magisk, KernelSU, APatch and older SuperSU put su (or its marker).
    private val SU_PATHS = listOf(
        "/system/bin/su", "/system/xbin/su", "/sbin/su", "/su/bin/su", "/system/sbin/su",
        "/vendor/bin/su", "/debug_ramdisk/su", "/data/adb/magisk", "/data/adb/ksu", "/data/adb/ap",
    )

    /** True when a su binary can be seen (the app may not have been granted root yet). */
    fun suPresent(): Boolean {
        if (SU_PATHS.any { runCatching { File(it).exists() }.getOrDefault(false) }) return true
        val path = System.getenv("PATH") ?: return false
        return path.split(':').any { dir -> runCatching { File(dir, "su").exists() }.getOrDefault(false) }
    }

    /**
     * What is known without asking: never shows a root prompt. KernelSU and
     * APatch hide su from apps they have not allowed, so an installed manager
     * also counts as root found.
     */
    fun state(context: Context? = null): RootState = when {
        runCatching { Shell.isAppGrantedRoot() == true }.getOrDefault(false) -> RootState.GRANTED
        suPresent() -> RootState.NOT_GRANTED
        context != null && RootManager.installed(context) != null -> RootState.NOT_GRANTED
        else -> RootState.NONE
    }

    /**
     * Asks su for a root shell. Magisk, KernelSU or APatch show their "Allow?" prompt the
     * first time. Blocking: call it off the main thread. A shell refused earlier is closed
     * first, so a new tap asks again instead of reusing the refusal.
     */
    fun requestRoot(): Boolean = runCatching {
        Shell.getCachedShell()?.let { if (!it.isRoot) it.close() }
        Shell.getShell().isRoot
    }.getOrDefault(false)

    fun isRootAvailable(): Boolean = requestRoot()

    /**
     * Lowers the unprivileged-port floor to 1004 via a root shell so the upload server can
     * bind TCP 1004/1005 and UDP 1006. Some ROMs have no sysctl binary: the value is then
     * written to /proc directly. The floor is read back to be sure. Resets on reboot.
     */
    fun allowLowPorts(): Boolean = setPortFloor(Ports.COMMAND_PORT)

    /** The limit read with root: apps cannot read it themselves on most phones. */
    fun readPortFloor(): Int? = runCatching {
        Shell.cmd("cat $PORT_FLOOR").exec().out.firstOrNull()?.trim()?.toIntOrNull()
    }.getOrNull()

    private const val PORT_FLOOR = "/proc/sys/net/ipv4/ip_unprivileged_port_start"

    private fun setPortFloor(value: Int): Boolean = runCatching {
        Shell.cmd(
            "sysctl -w net.ipv4.ip_unprivileged_port_start=$value 2>/dev/null || echo $value > $PORT_FLOOR",
        ).exec()
        val now = Shell.cmd("cat $PORT_FLOOR").exec().out.firstOrNull()?.trim()?.toIntOrNull()
        now == value
    }.getOrDefault(false)

    // --- Kernels without ip_unprivileged_port_start (before Linux 4.11) ---
    // Root can still send the PS5's connections to high ports with iptables:
    // TCP 1004/1005 and UDP 1006 go to 41004-41006, which the app binds
    // without root. Search answers also leave from 41007, rewritten to come
    // from UDP 1006 (an answer to a broadcast search would otherwise come back
    // from the broadcast address). Rules live in their own chains, so removing
    // them leaves the phone as it was.
    const val REDIRECT_COMMAND_PORT = 41004
    const val REDIRECT_DATA_PORT = 41005
    const val REDIRECT_DISCOVERY_PORT = 41006
    const val REDIRECT_REPLY_PORT = 41007
    private const val CHAIN_PRE = "GTE_PRE"
    private const val CHAIN_POST = "GTE_POST"

    /** The shell lines that add the redirection (also checked by the tests). */
    fun redirectCommands(): List<String> = listOf(
        "IPT='iptables -w'; \$IPT -t nat -L -n >/dev/null 2>&1 || IPT=iptables",
        "\$IPT -t nat -N $CHAIN_PRE 2>/dev/null; \$IPT -t nat -F $CHAIN_PRE",
        "\$IPT -t nat -A $CHAIN_PRE -p tcp --dport ${Ports.COMMAND_PORT} -j REDIRECT --to-ports $REDIRECT_COMMAND_PORT",
        "\$IPT -t nat -A $CHAIN_PRE -p tcp --dport ${Ports.DATA_PORT} -j REDIRECT --to-ports $REDIRECT_DATA_PORT",
        "\$IPT -t nat -A $CHAIN_PRE -p udp --dport ${Ports.DISCOVERY_PORT} -j REDIRECT --to-ports $REDIRECT_DISCOVERY_PORT",
        "\$IPT -t nat -C PREROUTING -j $CHAIN_PRE 2>/dev/null || \$IPT -t nat -I PREROUTING -j $CHAIN_PRE",
        "\$IPT -t nat -N $CHAIN_POST 2>/dev/null; \$IPT -t nat -F $CHAIN_POST",
        "\$IPT -t nat -A $CHAIN_POST -p udp --sport $REDIRECT_REPLY_PORT -j MASQUERADE --to-ports ${Ports.DISCOVERY_PORT}",
        "\$IPT -t nat -C POSTROUTING -j $CHAIN_POST 2>/dev/null || \$IPT -t nat -I POSTROUTING -j $CHAIN_POST",
        "\$IPT -t nat -S $CHAIN_PRE; \$IPT -t nat -S $CHAIN_POST",
    )

    fun removeRedirectCommands(): List<String> = listOf(
        "IPT='iptables -w'; \$IPT -t nat -L -n >/dev/null 2>&1 || IPT=iptables",
        "\$IPT -t nat -D PREROUTING -j $CHAIN_PRE 2>/dev/null; \$IPT -t nat -F $CHAIN_PRE 2>/dev/null; \$IPT -t nat -X $CHAIN_PRE 2>/dev/null",
        "\$IPT -t nat -D POSTROUTING -j $CHAIN_POST 2>/dev/null; \$IPT -t nat -F $CHAIN_POST 2>/dev/null; \$IPT -t nat -X $CHAIN_POST 2>/dev/null",
    )

    /** True when the rules printed back by iptables -S hold all four redirections. */
    fun redirectInPlace(rules: List<String>): Boolean {
        val text = rules.joinToString("\n")
        return listOf("$REDIRECT_COMMAND_PORT", "$REDIRECT_DATA_PORT", "$REDIRECT_DISCOVERY_PORT").all { "--to-ports $it" in text } &&
            "--sport $REDIRECT_REPLY_PORT" in text
    }

    /** Adds the redirection; returns null when it is in place, else what iptables said. */
    fun redirectPorts(): String? = runCatching {
        val result = Shell.cmd(*redirectCommands().toTypedArray()).exec()
        if (redirectInPlace(result.out)) null
        else (result.err + result.out).filter { it.isNotBlank() }.takeLast(3).joinToString(" | ").ifBlank { "iptables gave no rules" }
    }.getOrElse { it.message ?: it.javaClass.simpleName }

    fun removeRedirect() {
        runCatching { Shell.cmd(*removeRedirectCommands().toTypedArray()).exec() }
    }

    /**
     * Opens the PS5 ports with root: the stock ports when the kernel lets the
     * floor go down, else the iptables redirection. Each step is logged.
     */
    fun openPorts(log: (String) -> Unit): PortMode? {
        if (allowLowPorts()) {
            log("[root] ports 1004-1006 opened (ip_unprivileged_port_start = 1004)")
            return PortMode.STOCK
        }
        val floor = Ports.unprivilegedPortStart()
        log("[root] ip_unprivileged_port_start " + (if (floor == null) "does not exist on this kernel (before Linux 4.11)" else "stays at $floor") +
            ": redirecting the ports with iptables instead")
        val problem = redirectPorts()
        if (problem == null) {
            log("[root] iptables: TCP 1004/1005 and UDP 1006 go to $REDIRECT_COMMAND_PORT-$REDIRECT_DISCOVERY_PORT until the transfer ends")
            return PortMode.REDIRECT
        }
        log("[root] iptables could not redirect the ports: $problem")
        removeRedirect()
        return null
    }

    /** Puts the phone back as it was: [floor] is the limit read before the ports were opened. */
    fun closePorts(mode: PortMode?, floor: Int = 1024) {
        when (mode) {
            PortMode.STOCK -> setPortFloor(floor)
            PortMode.REDIRECT -> removeRedirect()
            null -> Unit
        }
    }

    // --- Diagnostics: what su says, without asking for root ---

    /** "su -v" and the manager seen, for the technical details of the log. */
    fun diagnostics(context: Context): List<String> {
        val lines = mutableListOf<String>()
        val manager = RootManager.installed(context)
        lines += "[root] su ${if (suPresent()) "found" else "not visible to this app"}; manager: ${manager?.label ?: "none found"}; " +
            "shell: ${runCatching { Shell.isAppGrantedRoot() }.getOrNull()?.let { if (it) "root" else "not root" } ?: "not opened yet"}"
        suVersion()?.let { lines += "[root] su -v: $it" }
        return lines
    }

    private fun suVersion(): String? = runCatching {
        val process = ProcessBuilder("su", "-v").redirectErrorStream(true).start()
        if (!process.waitFor(3, TimeUnit.SECONDS)) {
            process.destroy()
            return@runCatching "no answer"
        }
        process.inputStream.bufferedReader().readText().trim().take(80).ifBlank { "exit ${process.exitValue()}" }
    }.getOrNull()
}
