package com.garlictransfer.android.ui.screens

import android.app.Application
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.foundation.clickable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Science
import androidx.compose.material3.Surface
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import com.garlictransfer.core.EntryGroups
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.CloudDownload
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.PowerSettingsNew
import androidx.compose.material.icons.outlined.RestartAlt
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.garlictransfer.android.R
import com.garlictransfer.android.db.AndroidSqlDbFactory
import com.garlictransfer.android.session.AccountIds
import com.garlictransfer.android.session.ConsoleSession
import com.garlictransfer.android.session.IdentityChoice
import com.garlictransfer.android.session.Profiles
import com.garlictransfer.android.session.TransferKeepAlive
import com.garlictransfer.android.settings.AppSettings
import com.garlictransfer.android.ui.components.CopyLogButton
import com.garlictransfer.android.ui.components.LogView
import com.garlictransfer.android.ui.components.SectionCard
import com.garlictransfer.android.ui.components.formatBytes
import com.garlictransfer.core.ConsoleUser
import com.garlictransfer.core.DiscoveredConsole
import com.garlictransfer.core.PairingOptions
import com.garlictransfer.core.SaveEntry
import com.garlictransfer.core.TransferEvent
import com.garlictransfer.core.TransferListener
import com.garlictransfer.core.oracle.HtosDeriver
import com.garlictransfer.core.oracle.OracleDeriver
import com.garlictransfer.core.pair.Pairing
import com.garlictransfer.core.DtException
import com.garlictransfer.android.root.PortLease
import com.garlictransfer.android.root.PortMode
import com.garlictransfer.android.root.Ports
import com.garlictransfer.android.root.RootHelper
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** One session log line; [detail] lines are technical (English) and hidden unless asked for. */
data class LogLine(val text: String, val detail: Boolean = false)

enum class ConsolePhase { Idle, Connecting, PowerRequired, Browsing, Downloading, Finishing, Done, Failed }

data class ConsoleUiState(
    val console: DiscoveredConsole? = null,
    val phase: ConsolePhase = ConsolePhase.Idle,
    val identity: IdentityChoice = IdentityChoice.AccountId,
    val accountId: String = "",
    val hasPairing: Boolean = false,
    val hasMetadata: Boolean = false,
    val entries: List<SaveEntry> = emptyList(),
    val users: List<ConsoleUser> = emptyList(),
    val selected: Set<Long> = emptySet(),
    val log: List<LogLine> = emptyList(),
    val showDetails: Boolean = false,
    val pairingActive: Boolean = false,
    val error: String? = null,
) {
    val busy: Boolean
        get() = phase == ConsolePhase.Connecting || phase == ConsolePhase.Downloading ||
            phase == ConsolePhase.Finishing || phase == ConsolePhase.PowerRequired
}

class ConsoleViewModel(application: Application) : AndroidViewModel(application) {
    var ui by mutableStateOf(ConsoleUiState())
        private set

    // Transfer events arrive on IO threads while the screen changes the state
    // on the main thread: every change goes through one lock, so a log line
    // never undoes a phase change made at the same moment.
    private val lock = Any()
    private fun update(change: (ConsoleUiState) -> ConsoleUiState) {
        synchronized(lock) { ui = change(ui) }
    }

    private var session: ConsoleSession? = null
    private var pairingJob: Job? = null
    private var pairingStop: Pairing.Stop? = null

    private val listener = TransferListener { event ->
        when (event) {
            is TransferEvent.Status -> appendLog(event.message)
            is TransferEvent.Log -> appendLog(event.message, event.detail)
            is TransferEvent.PowerRequired -> {
                appendLog(event.message)
                update { it.copy(phase = ConsolePhase.PowerRequired) }
            }
            is TransferEvent.Entries -> update { it.copy(entries = event.entries, users = event.users, phase = ConsolePhase.Browsing) }
            is TransferEvent.Ready -> {
                appendLog(event.message)
                update { it.copy(phase = ConsolePhase.Browsing) }
            }
            is TransferEvent.Downloaded -> {
                appendLog("Downloaded ${event.entryIds.size} entr${if (event.entryIds.size == 1) "y" else "ies"}")
                update { it.copy(selected = it.selected - event.entryIds.toSet()) }
            }
            is TransferEvent.Done -> {
                appendLog(event.message)
                update { it.copy(phase = ConsolePhase.Done) }
            }
            is TransferEvent.Error -> {
                appendLog("Error: ${event.message}")
                update { it.copy(phase = ConsolePhase.Failed, error = event.message) }
            }
        }
    }

    fun attach(console: DiscoveredConsole) {
        if (ui.console?.hostId == console.hostId) return
        pairingStop?.stop()
        session?.close()
        session = null
        val profileDir = Profiles.dir(getApplication(), console.hostId)
        val pairing = Profiles.pairingPrefix(getApplication(), console.hostId, console.firmware)
        val hasPairing = pairing.isFile && pairing.length() == 32L
        val hasMetadata = java.io.File(profileDir, "metadata.db").isFile
        // The account ID typed last time for this PS5, and the best identity
        // already available, so a second browse is one tap.
        val remembered = AccountIds.remembered(getApplication(), console.hostId)
        val identity = when {
            hasPairing -> IdentityChoice.PairingPrefix
            remembered.isEmpty() && hasMetadata -> IdentityChoice.MetadataOwner
            else -> IdentityChoice.AccountId
        }
        update {
            ConsoleUiState(
                console = console,
                identity = identity,
                accountId = remembered,
                hasPairing = hasPairing,
                hasMetadata = hasMetadata,
                showDetails = AppSettings.load(getApplication()).showLogDetails,
            )
        }
    }

    // Like "Show technical details" under the PC log: the extra lines are
    // always recorded, the box only shows or hides them, and it is remembered.
    fun setShowDetails(show: Boolean) {
        update { it.copy(showDetails = show) }
        viewModelScope.launch(Dispatchers.IO) {
            val app = getApplication<Application>()
            runCatching { AppSettings.save(app, AppSettings.load(app).copy(showLogDetails = show)) }
        }
    }

    fun selectIdentity(choice: IdentityChoice) {
        update { it.copy(identity = choice, error = null) }
    }

    // Decimal (as the PS5 shows it) or the 16 hexadecimal characters of the
    // desktop app's saved accounts; spaces and dashes are dropped.
    fun updateAccountId(value: String) {
        val cleaned = value.filterNot { char -> char.isWhitespace() || char == '-' }.take(24)
        update { it.copy(accountId = cleaned, error = null) }
    }

    // Saves only: the experimental entries are picked one by one, on purpose.
    fun selectAll() {
        update {
            val saves = EntryGroups.of(it.entries, it.users).saveIds
            it.copy(selected = if (saves.isNotEmpty() && it.selected.containsAll(saves)) it.selected - saves else it.selected + saves)
        }
    }

    fun toggleSelected(id: Long) {
        update { it.copy(selected = if (id in it.selected) it.selected - id else it.selected + id) }
    }

    fun browse() {
        val console = ui.console ?: return
        if (ui.busy) return
        val decimal = if (ui.identity == IdentityChoice.AccountId) AccountIds.decimal(ui.accountId) else ""
        if (ui.identity == IdentityChoice.AccountId && decimal == null) {
            update { it.copy(error = getApplication<Application>().getString(R.string.console_account_invalid)) }
            return
        }
        if (ui.identity == IdentityChoice.AccountId) AccountIds.remember(getApplication(), console.hostId, ui.accountId.trim())
        val identity = ui.identity
        val settings = AppSettings.load(getApplication())
        if (settings.useRemoteOracle && settings.workerKey.isBlank()) {
            update { it.copy(error = getApplication<Application>().getString(R.string.garlic_key_missing)) }
            return
        }
        val profileDir = Profiles.dir(getApplication(), console.hostId)
        profileDir.mkdirs()
        val prefix = Profiles.pairingPrefix(getApplication(), console.hostId, console.firmware)
        // A failed or finished session still holds its sockets: close it first.
        session?.close()
        val activeSession = ConsoleSession(console, settings, profileDir, AndroidSqlDbFactory, listener)
        session = activeSession
        update { it.copy(phase = ConsolePhase.Connecting, error = null, entries = emptyList(), selected = emptySet()) }
        TransferKeepAlive.start(getApplication(), getApplication<Application>().getString(R.string.keepalive_browse))
        viewModelScope.launch(Dispatchers.IO) {
            try {
                activeSession.browse(identity, decimal.orEmpty(), prefix)
                update { it.copy(hasMetadata = true) }
            } catch (failure: Exception) {
                val message = failure.message ?: failure.javaClass.simpleName
                appendLog("Error: $message")
                appendFailureDetails(failure)
                update { it.copy(phase = ConsolePhase.Failed, error = message) }
            }
            finally {
                TransferKeepAlive.stop(getApplication())
            }
        }
    }

    fun downloadSelected() {
        val activeSession = session ?: return
        val ids = ui.selected.sorted()
        if (ids.isEmpty()) return
        update { it.copy(phase = ConsolePhase.Downloading, error = null) }
        TransferKeepAlive.start(getApplication(), getApplication<Application>().getString(R.string.keepalive_download))
        viewModelScope.launch(Dispatchers.IO) {
            try {
                activeSession.downloadEntries(ids)
            } catch (failure: Exception) {
                val message = failure.message ?: failure.javaClass.simpleName
                appendLog("Error: $message")
                appendFailureDetails(failure)
                update { it.copy(phase = ConsolePhase.Failed, error = message) }
            }
            finally {
                TransferKeepAlive.stop(getApplication())
            }
        }
    }

    fun finishAndReboot() {
        val activeSession = session ?: return
        update { it.copy(phase = ConsolePhase.Finishing, error = null) }
        TransferKeepAlive.start(getApplication(), getApplication<Application>().getString(R.string.keepalive_finish))
        viewModelScope.launch(Dispatchers.IO) {
            try {
                activeSession.finishAndReboot()
            } catch (failure: Exception) {
                val message = failure.message ?: failure.javaClass.simpleName
                appendLog("Error: $message")
                appendFailureDetails(failure)
                update { it.copy(phase = ConsolePhase.Failed, error = message) }
            }
            finally {
                TransferKeepAlive.stop(getApplication())
            }
        }
    }

    fun startPairing() {
        if (ui.pairingActive) return
        val console = ui.console ?: return
        val settings = AppSettings.load(getApplication())
        // Volunteer workers need the GarlicSaves key: say so before listening.
        if (settings.useRemoteOracle && settings.workerKey.isBlank()) {
            val message = getApplication<Application>().getString(R.string.garlic_key_missing)
            appendLog("[pair] $message")
            update { it.copy(error = message) }
            return
        }
        val prefix = Profiles.pairingPrefix(getApplication(), console.hostId, console.firmware)
        val baseOptions = PairingOptions(
            ps5Ip = console.host,
            hostId = console.hostId,
            systemVersion = console.firmware,
            oracleHost = settings.oracleHost,
            oraclePort = settings.oraclePort,
            prefixPath = prefix.absolutePath,
            // GarlicTransfer Enhanced 0.5.5: Settings → pairing window (5 to 30 minutes).
            durationSec = settings.pairWaitMinutes * 60,
        )
        // An upload uses the same ports: one of them at a time.
        if (!PortLease.reserve(PAIRING_HOLDER)) {
            update { it.copy(error = getApplication<Application>().getString(R.string.ports_busy)) }
            return
        }
        val stop = Pairing.Stop()
        pairingStop = stop
        update { it.copy(pairingActive = true, error = null) }
        // The wait can last 30 minutes: the phone must not cut it when its screen turns off.
        TransferKeepAlive.start(getApplication(), getApplication<Application>().getString(R.string.keepalive_browse))
        appendLog("[pair] pairing listener starting; select “GarlicTransfer Pairing” on the PS5")
        pairingJob = pairingScope.launch {
            var portMode: PortMode? = null
            var options = baseOptions
            try {
                // The PS5 answers on UDP 1006 and TCP 1004: below 1024, so most
                // phones need root. Open them with root when it is there; else
                // stop with a clear message instead of "network error".
                if (Ports.lowPortsBlocked()) {
                    if (!RootHelper.isRootAvailable()) {
                        RootHelper.diagnostics(getApplication()).forEach { appendLog(it) }
                        throw DtException(getApplication<Application>().getString(R.string.pair_needs_root))
                    }
                    // The stock ports, or iptables on kernels without ip_unprivileged_port_start.
                    portMode = PortLease.open(getApplication()) { appendLog(it) }
                        ?: throw DtException(getApplication<Application>().getString(R.string.root_open_failed))
                    if (portMode == PortMode.REDIRECT) {
                        options = baseOptions.copy(
                            commandPort = RootHelper.REDIRECT_COMMAND_PORT,
                            discoveryPort = RootHelper.REDIRECT_DISCOVERY_PORT,
                            advertisedCommandPort = Ports.COMMAND_PORT,
                            replyPort = RootHelper.REDIRECT_REPLY_PORT,
                        )
                    }
                    appendLog("[pair] root: ports 1004–1006 opened until pairing ends")
                }
                val deriver = if (settings.useRemoteOracle && settings.serverUrl.isNotBlank()) {
                    HtosDeriver(settings.serverUrl, settings.workerKey, onLog = { appendLog(it) }, sleeper = stop::sleep)
                } else {
                    OracleDeriver(settings.oracleHost, settings.oraclePort)
                }
                Pairing.pair(options, deriver, listener, stop)
                appendLog("[pair] pairing saved for this PS5; return to its home screen, then browse saves")
                update { it.copy(hasPairing = true) }
            } catch (stopped: Pairing.Stopped) {
                appendLog("[pair] cancelled")
            } catch (failure: Exception) {
                val message = failure.message
                // Pairing already wrote its own "Error: …" line: no second copy.
                if (!message.isNullOrEmpty() && ui.log.lastOrNull { !it.detail }?.text?.startsWith("Error:") != true) appendLog("[pair] $message")
                appendFailureDetails(failure)
                if (!message.isNullOrEmpty()) update { it.copy(error = message) }
            } finally {
                PortLease.close(getApplication(), portMode)
                PortLease.free(PAIRING_HOLDER)
                TransferKeepAlive.stop(getApplication())
                update { it.copy(pairingActive = false) }
            }
        }
    }

    fun cancelPairing() {
        // The listener closes now, and the ports with it (see startPairing).
        pairingStop?.stop()
    }

    override fun onCleared() {
        pairingStop?.stop()
        session?.close()
        super.onCleared()
    }

    private companion object {
        const val PAIRING_HOLDER = "pairing"

        // Not the scope of the screen: closing the app must still close the ports.
        val pairingScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    }

    private fun appendLog(line: String, detail: Boolean = false) {
        update { it.copy(log = (it.log + LogLine(line, detail)).takeLast(600)) }
    }

    /** The exception, its causes and where it came from, as technical lines. */
    private fun appendFailureDetails(failure: Throwable) {
        failureDetails(failure).forEach { appendLog(it, detail = true) }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ConsoleScreen(console: DiscoveredConsole, vm: ConsoleViewModel = viewModel()) {
    LaunchedEffect(console.hostId) { vm.attach(console) }
    val ui = vm.ui
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item { ConsoleHeader(console, ui, vm) }

        if (ui.phase == ConsolePhase.Idle || ui.phase == ConsolePhase.Failed || ui.phase == ConsolePhase.Done) {
            item { IdentityCard(ui, vm) }
        }
        if (ui.phase == ConsolePhase.PowerRequired) {
            item { PowerCard() }
        }
        if (ui.phase == ConsolePhase.Browsing || ui.phase == ConsolePhase.Downloading) {
            item { EntriesCard(ui, vm) }
        }
        if (ui.phase == ConsolePhase.Done) {
            item {
                SectionCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Outlined.CheckCircle, contentDescription = null, tint = MaterialTheme.colorScheme.tertiary)
                        Spacer(Modifier.width(10.dp))
                        Text(
                            stringResource(R.string.console_done),
                            style = MaterialTheme.typography.bodyMedium,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }
        ui.error?.let { error ->
            item {
                SectionCard {
                    Text(error, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
        if (ui.busy) {
            item { LinearProgressIndicator(modifier = Modifier.fillMaxWidth()) }
        }
        item {
            SectionCard {
                // Two lines when the title and the box do not fit on one.
                FlowRow(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(
                        stringResource(R.string.log_title),
                        style = MaterialTheme.typography.titleSmall,
                        modifier = Modifier.align(Alignment.CenterVertically),
                    )
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.clickable { vm.setShowDetails(!ui.showDetails) },
                    ) {
                        Checkbox(checked = ui.showDetails, onCheckedChange = vm::setShowDetails)
                        Text(stringResource(R.string.log_details), style = MaterialTheme.typography.bodySmall)
                    }
                }
                val shown = visibleLog(ui.log, ui.showDetails)
                LogView(shown, height = if (ui.showDetails) 360.dp else 240.dp)
                CopyLogButton(shown)
            }
        }
    }
}

@Composable
private fun ConsoleHeader(console: DiscoveredConsole, ui: ConsoleUiState, vm: ConsoleViewModel) {
    SectionCard {
        Text(console.name, style = MaterialTheme.typography.titleLarge)
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(console.host, style = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace), color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(
                stringResource(R.string.console_header_details, console.firmware, console.hostId),
                style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (!ui.busy && ui.phase != ConsolePhase.Browsing) {
            Spacer(Modifier.width(0.dp))
            if (ui.pairingActive) {
                OutlinedButton(onClick = vm::cancelPairing, modifier = Modifier.fillMaxWidth()) {
                    Icon(Icons.Outlined.Link, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(stringResource(R.string.console_pair_cancel))
                }
            } else {
                TextButton(onClick = vm::startPairing, modifier = Modifier.fillMaxWidth()) {
                    Icon(Icons.Outlined.Link, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(stringResource(R.string.console_pair))
                }
            }
            Text(
                stringResource(R.string.console_pair_hint),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun IdentityCard(ui: ConsoleUiState, vm: ConsoleViewModel) {
    SectionCard {
        Text(stringResource(R.string.console_identity_title), style = MaterialTheme.typography.titleMedium)
        Text(
            stringResource(R.string.console_identity_body),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        IdentityOption(
            label = stringResource(R.string.console_identity_account),
            selected = ui.identity == IdentityChoice.AccountId,
            enabled = true,
            onSelect = { vm.selectIdentity(IdentityChoice.AccountId) },
        )
        if (ui.identity == IdentityChoice.AccountId) {
            OutlinedTextField(
                value = ui.accountId,
                onValueChange = vm::updateAccountId,
                modifier = Modifier.fillMaxWidth(),
                placeholder = { Text(stringResource(R.string.console_identity_account_hint)) },
                supportingText = { Text(stringResource(R.string.console_identity_account_support)) },
                isError = ui.accountId.isNotBlank() && AccountIds.decimal(ui.accountId) == null,
                singleLine = true,
                textStyle = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii, imeAction = androidx.compose.ui.text.input.ImeAction.Go),
                keyboardActions = androidx.compose.foundation.text.KeyboardActions(onGo = { vm.browse() }),
            )
        }
        IdentityOption(
            label = stringResource(R.string.console_identity_pairing),
            selected = ui.identity == IdentityChoice.PairingPrefix,
            enabled = ui.hasPairing,
            onSelect = { vm.selectIdentity(IdentityChoice.PairingPrefix) },
        )
        IdentityOption(
            label = stringResource(R.string.console_identity_metadata),
            selected = ui.identity == IdentityChoice.MetadataOwner,
            enabled = ui.hasMetadata,
            onSelect = { vm.selectIdentity(IdentityChoice.MetadataOwner) },
        )
        Button(
            onClick = vm::browse,
            modifier = Modifier.fillMaxWidth(),
            enabled = when (ui.identity) {
                IdentityChoice.AccountId -> AccountIds.decimal(ui.accountId) != null
                IdentityChoice.PairingPrefix -> ui.hasPairing
                IdentityChoice.MetadataOwner -> ui.hasMetadata
            },
        ) {
            Icon(Icons.Outlined.CloudDownload, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.console_browse))
        }
    }
}

@Composable
private fun IdentityOption(label: String, selected: Boolean, enabled: Boolean, onSelect: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .selectable(selected = selected, enabled = enabled, onClick = onSelect),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = onSelect, enabled = enabled)
        Text(
            label,
            modifier = Modifier.weight(1f),
            style = MaterialTheme.typography.bodyMedium,
            color = if (enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.5f),
        )
    }
}

@Composable
private fun PowerCard() {
    SectionCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.PowerSettingsNew, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(28.dp))
            Spacer(Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(stringResource(R.string.console_power_title), style = MaterialTheme.typography.titleMedium)
                Text(stringResource(R.string.console_power_body), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun EntriesCard(ui: ConsoleUiState, vm: ConsoleViewModel) {
    val interactive = ui.phase == ConsolePhase.Browsing
    val groups = remember(ui.entries, ui.users) { EntryGroups.of(ui.entries, ui.users) }
    var showOther by rememberSaveable { mutableStateOf(false) }
    SectionCard {
        Text(stringResource(R.string.console_entries_title), style = MaterialTheme.typography.titleMedium)
        if (groups.saves.isEmpty()) {
            Text(
                stringResource(R.string.console_no_saves),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        // Saves: one group per PS5 user, like the desktop app.
        groups.saves.forEach { group ->
            GroupHeader(group.name, group.entries.size)
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                group.entries.forEach { entry -> EntryRow(entry, ui, vm, interactive, showKind = false) }
            }
        }
        // Everything that is not a save (applications, profiles, media, the raw
        // "00…" folders): folded away and marked experimental, as on desktop.
        if (groups.experimental.isNotEmpty()) {
            Surface(
                shape = RoundedCornerShape(12.dp),
                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp)) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { showOther = !showOther }
                            .padding(vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Outlined.Science, contentDescription = null, tint = MaterialTheme.colorScheme.secondary, modifier = Modifier.size(20.dp))
                        Spacer(Modifier.width(8.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(stringResource(R.string.console_other_title, groups.experimental.size), style = MaterialTheme.typography.titleSmall)
                            Text(
                                stringResource(R.string.console_other_hint),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        Icon(
                            if (showOther) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                            contentDescription = stringResource(if (showOther) R.string.console_other_hide else R.string.console_other_show),
                        )
                    }
                    if (showOther) {
                        for ((label, list) in listOf(
                            R.string.console_kind_apps to groups.apps,
                            R.string.console_kind_profiles to groups.profiles,
                            R.string.console_kind_media to groups.media,
                            R.string.console_kind_other to groups.other,
                        )) {
                            if (list.isEmpty()) continue
                            GroupHeader(stringResource(label), list.size)
                            list.forEach { entry -> EntryRow(entry, ui, vm, interactive, showKind = true) }
                        }
                    }
                }
            }
        }
        // Stacked: long translations of either label never squeeze the other.
        val saveIds = groups.saveIds
        val allSaves = saveIds.isNotEmpty() && ui.selected.containsAll(saveIds)
        FlowRow(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            TextButton(onClick = vm::selectAll, enabled = interactive && saveIds.isNotEmpty()) {
                Text(stringResource(if (allSaves) R.string.console_select_none else R.string.console_select_all_saves))
            }
            Text(
                stringResource(R.string.console_selected_count, ui.selected.size, ui.entries.size),
                modifier = Modifier.align(Alignment.CenterVertically).padding(horizontal = 12.dp),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Button(
            onClick = vm::downloadSelected,
            enabled = interactive && ui.selected.isNotEmpty(),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Icon(Icons.Outlined.CloudDownload, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.console_download_selected))
        }
        OutlinedButton(onClick = vm::finishAndReboot, enabled = interactive, modifier = Modifier.fillMaxWidth()) {
            Icon(Icons.Outlined.RestartAlt, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(6.dp))
            Text(stringResource(R.string.console_finish))
        }
    }
}

@Composable
private fun GroupHeader(title: String, count: Int) {
    Row(modifier = Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(
            title,
            modifier = Modifier.weight(1f),
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.primary,
            maxLines = 1,
            overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
        )
        Text("$count", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
private fun EntryRow(entry: SaveEntry, ui: ConsoleUiState, vm: ConsoleViewModel, interactive: Boolean, showKind: Boolean) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .selectable(
                selected = entry.id in ui.selected,
                enabled = interactive,
                onClick = { vm.toggleSelected(entry.id) },
            )
            .padding(vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Checkbox(
            checked = entry.id in ui.selected,
            onCheckedChange = { vm.toggleSelected(entry.id) },
            enabled = interactive,
        )
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(entry.title, style = MaterialTheme.typography.bodyMedium)
            Text(
                if (showKind) formatBytes(entry.size) else "${formatBytes(entry.size)} · #${entry.id}",
                style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (entry.downloaded) {
            Spacer(Modifier.width(6.dp))
            Icon(
                Icons.Outlined.CheckCircle,
                contentDescription = stringResource(R.string.console_downloaded),
                tint = MaterialTheme.colorScheme.tertiary,
                modifier = Modifier.size(18.dp),
            )
        }
    }
}

// Function = Owner Name
// The PS5 user's name for an owner ID, or the ID when the list has no name.
internal fun ownerName(users: List<ConsoleUser>, owner: String): String =
    users.firstOrNull { it.id.equals(owner, ignoreCase = true) }?.name?.takeIf { it.isNotBlank() } ?: owner

/** The lines to show: technical ones only when the box is ticked. */
fun visibleLog(log: List<LogLine>, showDetails: Boolean): List<String> =
    log.filter { showDetails || !it.detail }.map { it.text }

/** "Exception: class: message", each cause, and the app's own stack frames. */
fun failureDetails(failure: Throwable): List<String> {
    val lines = mutableListOf<String>()
    var current: Throwable? = failure
    var depth = 0
    while (current != null && depth < 5) {
        lines += (if (depth == 0) "[error] " else "[error] caused by ") + "${current.javaClass.name}: ${current.message}"
        current = current.cause?.takeIf { it !== current }
        depth++
    }
    failure.stackTrace
        .filter { it.className.startsWith("com.garlictransfer") }
        .take(6)
        .forEach { lines += "[error]   at ${it.className.substringAfterLast('.')}.${it.methodName}(${it.fileName}:${it.lineNumber})" }
    return lines
}
