package com.garlictransfer.core.pair

import com.garlictransfer.core.DtException
import com.garlictransfer.core.PairingOptions
import com.garlictransfer.core.TransferEvent
import com.garlictransfer.core.TransferListener
import com.garlictransfer.core.crypto.CommandHeader
import com.garlictransfer.core.crypto.RecordLayer
import com.garlictransfer.core.oracle.KeyDeriver
import com.garlictransfer.core.util.hexToBytes
import com.garlictransfer.core.util.recvExact
import com.garlictransfer.core.util.toHex
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.SequenceInputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.PosixFilePermissions
import java.security.SecureRandom

/**
 * One-time pairing listener (port of poc/dt_pair.py): captures the console's 0x91 power
 * request and keeps its first 32 bytes for future approvals. Never sends an encrypted
 * response and never opens the data port.
 */
object Pairing {
    const val PREFIX_SIZE = 32
    const val POWER_BODY_SIZE = 88

    /** Handshake completion, command header and request body. */
    private const val REQUEST_RECORDS = 3

    /** The PS5 sends its request within seconds of the handshake. */
    private const val REQUEST_READ_MS = 60_000

    /** The PS5 left before its whole request arrived: listen again. */
    private class RequestLost(message: String) : Exception(message)

    /** The pairing was cancelled by the user: not an error. */
    class Stopped : DtException("Pairing cancelled.")

    /** Closes the listener of a running pairing at once, from another thread. */
    class Stop {
        private val open = mutableListOf<AutoCloseable>()

        @Volatile
        var stopped = false
            private set

        fun stop() {
            val closing = synchronized(open) {
                stopped = true
                open.toList().also { open.clear() }
            }
            closing.forEach { runCatching { it.close() } }
        }

        internal fun watch(resource: AutoCloseable) {
            val late = synchronized(open) { if (!stopped) open.add(resource); stopped }
            if (late) runCatching { resource.close() }
        }

        /** A wait that ends as soon as the pairing is cancelled. */
        fun sleep(ms: Long) {
            val until = System.nanoTime() + ms * 1_000_000L
            while (true) {
                if (stopped) throw Stopped()
                val left = (until - System.nanoTime()) / 1_000_000L
                if (left <= 0) return
                Thread.sleep(left.coerceIn(1L, 200L))
            }
        }
    }

    private const val HOST_ID = "020000000001"
    private const val HOST_NAME = "GarlicTransfer Pairing"
    private val HOST_ID_REGEX = Regex("[0-9a-fA-F]{12}")
    private val VERSION_REGEX = Regex("[0-9a-fA-F]{8}")
    private val IPV4_REGEX = Regex("""(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})""")
    private val random = SecureRandom()

    /** Runs the listener until pairing completes or the deadline passes; returns the prefix file. */
    fun pair(options: PairingOptions, deriver: KeyDeriver, listener: TransferListener? = null, stop: Stop = Stop()): File {
        val ps5 = parseIpv4(options.ps5Ip) ?: throw DtException("ps5Ip must be an IPv4 address from discovery")
        validate(options)
        val bindIp = options.bindIp ?: localIpv4For(options.ps5Ip)
        val deadlineNs = System.nanoTime() + options.durationSec.toLong() * 1_000_000_000L
        val discovery = DatagramSocket(null)
        val reply = options.replyPort?.let { DatagramSocket(null) }
        val server = ServerSocket()
        stop.watch(discovery)
        reply?.let(stop::watch)
        stop.watch(server)
        try {
            bindOrExplain(options.discoveryPort) { discovery.bind(InetSocketAddress("0.0.0.0", options.discoveryPort)) }
            options.replyPort?.let { port -> bindOrExplain(port) { reply?.bind(InetSocketAddress("0.0.0.0", port)) } }
            server.reuseAddress = true
            bindOrExplain(options.commandPort) { server.bind(InetSocketAddress(bindIp, options.commandPort), 1) }
            val discoveryThread = Thread({ discoveryLoop(discovery, bindIp, options, ps5, deadlineNs, reply) }, "gt-pair-ddp")
            discoveryThread.isDaemon = true
            discoveryThread.start()
            try {
                emit(listener, TransferEvent.Status("pairing", "Pairing listener ready. Select $HOST_NAME on the PS5."))
                val dest = File(options.prefixPath)
                while (true) {
                    if (stop.stopped) throw Stopped()
                    val remainingMs = (deadlineNs - System.nanoTime()) / 1_000_000L
                    if (remainingMs <= 0) throw DtException("pairing timed out")
                    server.soTimeout = remainingMs.coerceIn(1L, 500L).toInt()
                    val client = try {
                        server.accept()
                    } catch (e: SocketTimeoutException) {
                        continue
                    }
                    val fromConsole = (client.inetAddress as? Inet4Address)?.address?.contentEquals(ps5) == true
                    if (!fromConsole) {
                        runCatching { client.close() }
                        continue
                    }
                    stop.watch(client)
                    try {
                        emit(listener, TransferEvent.Status("pairing", "PS5 connected; reading its Data Transfer request."))
                        val (prefix, observedHostId) = try {
                            receivePrefix(client, deriver, deadlineNs, options.durationSec) { message ->
                                emit(listener, TransferEvent.Status("pairing", message))
                            }
                        } catch (e: RequestLost) {
                            // The listener stays open until the end of the chosen time.
                            emit(listener, TransferEvent.Status("pairing", "The PS5 disconnected too early. Still listening: select $HOST_NAME on the PS5 again."))
                            continue
                        }
                        if (!observedHostId.contentEquals(options.hostId.lowercase().hexToBytes())) {
                            throw DtException("Data Transfer request did not match the selected console")
                        }
                        savePrefix(prefix, dest)
                    } finally {
                        runCatching { client.close() }
                    }
                    emit(listener, TransferEvent.Done("paired"))
                    return dest
                }
            } finally {
                runCatching { discovery.close() }
                runCatching { reply?.close() }
                discoveryThread.join(2000)
            }
        } catch (e: Exception) {
            // Closing the sockets makes every read or wait above fail: that is the cancel.
            if (stop.stopped) throw Stopped()
            throw failed(e, listener)
        } finally {
            runCatching { discovery.close() }
            runCatching { server.close() }
        }
    }

    /** Tells the listener what went wrong and gives the exception to throw. */
    private fun failed(e: Exception, listener: TransferListener?): Exception {
        val failure = when (e) {
            is SocketTimeoutException -> DtException("pairing timed out")
            is DtException -> e
            // Say what went wrong ("Connection reset", "Network is unreachable"…)
            // instead of the same "network error" every time.
            else -> e.message?.takeIf { it.isNotBlank() }?.let { DtException(it) }
        }
        emit(listener, TransferEvent.Error(genericError(failure)))
        return if (e is SocketTimeoutException || e is DtException) failure!! else DtException(genericError(failure), e)
    }

    /** Atomic, 0600 write of the 32-byte prefix. */
    fun savePrefix(prefix: ByteArray, dest: File) {
        if (prefix.size != PREFIX_SIZE) throw DtException("pairing prefix must contain 32 bytes")
        val target = dest.absoluteFile
        val parent = target.parentFile ?: throw DtException("prefixPath must be an absolute private file path")
        val missing = generateSequence(parent) { it.parentFile }.takeWhile { !it.exists() }.toList()
        for (directory in missing.asReversed()) {
            if (!directory.mkdir() && !directory.isDirectory) {
                throw DtException("cannot create the pairing directory")
            }
            setPosix(directory, "rwx------")
        }
        val temporary = File.createTempFile(".pairing-", null, parent)
        try {
            temporary.writeBytes(prefix)
            setPosix(temporary, "rw-------")
            try {
                Files.move(temporary.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
            } catch (e: java.nio.file.AtomicMoveNotSupportedException) {
                Files.move(temporary.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
            }
            setPosix(target, "rw-------")
        } finally {
            temporary.delete()
        }
    }

    /**
     * Android keeps ports below 1024 for root: binding 1004 or 1006 fails with
     * "Permission denied" (EACCES). Name the port and what to do instead.
     */
    private inline fun bindOrExplain(port: Int, bind: () -> Unit) {
        try {
            bind()
        } catch (e: java.net.SocketException) {
            val message = e.message.orEmpty()
            if (port < 1024 && (message.contains("EACCES") || message.contains("ermission denied"))) {
                throw DtException(lowPortMessage(port), e)
            }
            throw e
        }
    }

    fun lowPortMessage(port: Int): String =
        "this device does not let apps listen on port $port without root (Android reserves ports below 1024). " +
            "Pairing is optional: browse with the owner's PSN account ID instead, or pair once with root"

    private fun genericError(cause: DtException?): String =
        "Pairing stopped (${cause?.message ?: "network error"}). Check the PS5, network, and oracle."

    private fun emit(listener: TransferListener?, event: TransferEvent) {
        try {
            listener?.onEvent(event)
        } catch (_: Exception) {
        }
    }

    private fun validate(options: PairingOptions) {
        if (!HOST_ID_REGEX.matches(options.hostId)) throw DtException("hostId must be 12 hexadecimal digits from discovery")
        if (!VERSION_REGEX.matches(options.systemVersion)) throw DtException("systemVersion must be eight hexadecimal digits from discovery")
        if (options.oracleHost.isBlank() || options.oraclePort !in 1..65535) throw DtException("invalid oracle address or port")
        if (options.prefixPath.isEmpty() || !File(options.prefixPath).isAbsolute) throw DtException("prefixPath must be an absolute private file path")
        if (options.durationSec !in 1..1800) throw DtException("duration must be between 1 and 1800 seconds")
    }

    private fun parseIpv4(text: String): ByteArray? {
        val match = IPV4_REGEX.matchEntire(text) ?: return null
        val out = ByteArray(4)
        for (i in 0 until 4) {
            val value = match.groupValues[i + 1].toIntOrNull() ?: return null
            if (value > 255) return null
            out[i] = value.toByte()
        }
        return out
    }

    private fun localIpv4For(ps5Ip: String): String {
        try {
            DatagramSocket().use { probe ->
                probe.connect(InetAddress.getByName(ps5Ip), 9)
                val address = probe.localAddress
                if (address is Inet4Address && !address.isAnyLocalAddress) return address.hostAddress
            }
        } catch (e: Exception) {
        }
        throw DtException("no local IPv4 route to the selected PS5")
    }

    internal fun discoveryReply(verb: String, bindIp: String, systemVersion: String, commandPort: Int): ByteArray? {
        val common = "HTTP/1.1 200 Ok\n" +
            "host-id:$HOST_ID\n" +
            "host-request-port:$commandPort\n" +
            "device-discovery-protocol-version:00030010\n"
        return when (verb) {
            "SRCH" -> (common + "host-type:PS5\nhost-name:$HOST_NAME\nsystem-version:$systemVersion\n").toByteArray(Charsets.US_ASCII)
            "LAUNCH4" -> {
                val v4 = parseIpv4(bindIp) ?: return null
                (common + "host-network:0\nhost-address:${ipv4Mapped(v4).toHex()}\n").toByteArray(Charsets.US_ASCII)
            }
            else -> null
        }
    }

    private fun ipv4Mapped(ip: ByteArray): ByteArray = ByteArray(10) + byteArrayOf(0xFF.toByte(), 0xFF.toByte()) + ip

    private fun discoveryLoop(
        socket: DatagramSocket,
        bindIp: String,
        options: PairingOptions,
        ps5: ByteArray,
        deadlineNs: Long,
        replySocket: DatagramSocket? = null,
    ) {
        socket.soTimeout = 500
        val buffer = ByteArray(4096)
        while (System.nanoTime() < deadlineNs && !socket.isClosed) {
            val packet = DatagramPacket(buffer, buffer.size)
            try {
                socket.receive(packet)
            } catch (e: Exception) {
                if (socket.isClosed) return else continue
            }
            val fromConsole = (packet.address as? Inet4Address)?.address?.contentEquals(ps5) == true
            if (!fromConsole) continue
            val verb = String(packet.data, packet.offset, packet.length, Charsets.US_ASCII).substringBefore(' ')
            val reply = discoveryReply(verb, bindIp, options.systemVersion.uppercase(), options.advertisedCommandPort ?: options.commandPort) ?: continue
            try {
                socket.send(DatagramPacket(reply, reply.size, packet.address, packet.port))
                replySocket?.let { runCatching { it.send(DatagramPacket(reply, reply.size, packet.address, packet.port)) } }
            } catch (e: Exception) {
                if (socket.isClosed) return
            }
        }
    }

    /**
     * The whole encrypted request, before the keys exist (record headers are plain:
     * version, sequence, size). The PS5 sends it right after the handshake, then hangs
     * up after about a minute without an answer: with the request in memory, the keys
     * can take the whole pairing window.
     */
    private fun readRequest(input: InputStream): ByteArray {
        val request = ByteArrayOutputStream()
        repeat(REQUEST_RECORDS) {
            val header = recvExact(input, 24)
            val size = java.nio.ByteBuffer.wrap(header).order(java.nio.ByteOrder.LITTLE_ENDIAN).getLong(16)
            if (size !in 0..0x400000L) throw DtException("invalid Data Transfer request length")
            request.write(header)
            request.write(recvExact(input, size.toInt() + 16))
        }
        return request.toByteArray()
    }

    /** Reads and validates one encrypted 0x91 request; sends no encrypted response. */
    private fun receivePrefix(
        socket: Socket,
        deriver: KeyDeriver,
        listenDeadlineNs: Long,
        durationSec: Int,
        status: (String) -> Unit,
    ): Pair<ByteArray, ByteArray> {
        refreshTimeout(socket, listenDeadlineNs)
        val live = socket.getInputStream()
        val output = socket.getOutputStream()
        val serverValue = ByteArray(16).also(random::nextBytes)
        val clientValue: ByteArray
        val request: ByteArray
        try {
            output.write(serverValue + ByteArray(48))
            output.flush()
            socket.soTimeout = REQUEST_READ_MS
            clientValue = recvExact(live, 64).copyOf(16)
            request = readRequest(live)
        } catch (e: IOException) {
            throw RequestLost(e.message ?: "connection closed")
        }
        // The chosen time starts again here: the keys get all of it.
        val deadlineNs = System.nanoTime() + durationSec.toLong() * 1_000_000_000L
        status("The PS5 request is saved. Waiting for the pairing keys, up to ${maxOf(1, durationSec / 60)} min; the PS5 can stop waiting after a minute, that is normal.")
        val keys = deriver.derive(clientValue, serverValue).swapped()
        val input = SequenceInputStream(ByteArrayInputStream(request), live)
        val records = RecordLayer(input, output)
        refreshTimeout(socket, deadlineNs)
        if (records.recv(keys.recvKey, keys.recvNoncePrefix, 0).isNotEmpty()) {
            throw DtException("unexpected handshake completion")
        }
        refreshTimeout(socket, deadlineNs)
        val headerBytes = records.recv(keys.recvKey, keys.recvNoncePrefix, 1)
        if (headerBytes.size != CommandHeader.SIZE) throw DtException("unexpected command header length")
        val header = CommandHeader.parse(headerBytes)
        if (header.cmd != 0x91 || header.bodySize != POWER_BODY_SIZE.toLong()) {
            throw DtException("expected an 88-byte Data Transfer power request")
        }
        val body = ByteArray(POWER_BODY_SIZE)
        var received = 0
        var sequence = 2L
        while (received < POWER_BODY_SIZE) {
            if (System.nanoTime() >= deadlineNs) throw DtException("pairing timed out")
            refreshTimeout(socket, deadlineNs)
            val chunk = records.recv(keys.recvKey, keys.recvNoncePrefix, sequence++)
            if (chunk.isEmpty() || received + chunk.size > POWER_BODY_SIZE) {
                throw DtException("invalid Data Transfer request length")
            }
            System.arraycopy(chunk, 0, body, received, chunk.size)
            received += chunk.size
        }
        return body.copyOf(PREFIX_SIZE) to body.copyOfRange(PREFIX_SIZE, 38)
    }

    private fun refreshTimeout(socket: Socket, deadlineNs: Long) {
        val remainingMs = (deadlineNs - System.nanoTime()) / 1_000_000L
        if (remainingMs <= 0) throw SocketTimeoutException("pairing timed out")
        // GarlicTransfer Enhanced 0.5.5: no 30 s limit per read; the GarlicSaves
        // keys can wait minutes in the queue, the pairing window is the limit.
        socket.soTimeout = remainingMs.coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
    }

    private fun setPosix(file: File, permissions: String) {
        try {
            Files.setPosixFilePermissions(file.toPath(), PosixFilePermissions.fromString(permissions))
        } catch (_: Exception) {
        }
    }
}
