package com.garlictransfer.android.ui.screens

import android.content.Context
import android.app.Application
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.selection.selectable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CloudUpload
import androidx.compose.material.icons.outlined.PowerSettingsNew
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.material.icons.outlined.SportsEsports
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.garlictransfer.android.R
import com.garlictransfer.android.db.AndroidSqlDbFactory
import com.garlictransfer.android.root.PortLease
import com.garlictransfer.android.root.Ports
import com.garlictransfer.android.root.RootHelper
import com.garlictransfer.android.root.RootManager
import com.garlictransfer.android.root.RootState
import com.garlictransfer.android.session.Profiles
import com.garlictransfer.android.settings.AppSettings
import com.garlictransfer.android.ui.LocalSnackbarHostState
import com.garlictransfer.android.ui.components.CopyLogButton
import com.garlictransfer.android.ui.components.EmptyState
import com.garlictransfer.android.ui.components.LogView
import com.garlictransfer.android.ui.components.RootNoticeDialog
import com.garlictransfer.android.ui.components.SectionCard
import com.garlictransfer.android.ui.components.formatBytes
import com.garlictransfer.android.upload.UploadController
import com.garlictransfer.android.upload.UploadService
import com.garlictransfer.android.upload.UploadState
import com.garlictransfer.android.upload.isActive
import com.garlictransfer.core.ConsoleUser
import com.garlictransfer.core.EntryKind
import com.garlictransfer.core.SaveEntry
import com.garlictransfer.core.channel.Downloads
import com.garlictransfer.core.metadata.Metadata
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

data class UploadUiState(
    val profiles: List<String> = emptyList(),
    val selectedProfile: String? = null,
    val users: List<ConsoleUser> = emptyList(),
    val saves: List<SaveEntry> = emptyList(),
    val selectedUser: String? = null,
    val selectedSaves: Set<Long> = emptySet(),
    val lowPortsBlocked: Boolean = true,
    val rootState: RootState = RootState.NONE,
    val requestingRoot: Boolean = false,
    val showRootDialog: Boolean = false,
    val message: String? = null,
)

class UploadViewModel(application: Application) : AndroidViewModel(application) {
    var ui by mutableStateOf(UploadUiState())
        private set

    // Changes come from the main thread and from IO work: one lock for all.
    private val lock = Any()
    private fun update(change: (UploadUiState) -> UploadUiState) {
        synchronized(lock) { ui = change(ui) }
    }

    // Reads the profile's metadata.db and manifests: off the main thread.
    fun refresh() {
        viewModelScope.launch(Dispatchers.IO) { load() }
    }

    private fun load() {
        val context = getApplication<Application>()
        val profiles = Profiles.available(context)
        val selected = ui.selectedProfile?.takeIf { it in profiles } ?: profiles.firstOrNull()
        var users = emptyList<ConsoleUser>()
        var saves = emptyList<SaveEntry>()
        if (selected != null) {
            runCatching {
                val dir = Profiles.dir(context, selected)
                val db = AndroidSqlDbFactory.open(Profiles.metadata(context, selected))
                try {
                    users = Metadata.readUsers(db)
                    val downloaded = Downloads.indexDownloadedManifests(dir)
                    saves = Metadata.readInventory(db, downloaded).first
                        .filter { it.kind == EntryKind.SAVE && it.downloaded }
                } finally {
                    runCatching { db.close() }
                }
            }
        }
        val blocked = Ports.lowPortsBlocked()
        val root = RootHelper.state(getApplication())
        update { current ->
            current.copy(
                profiles = profiles,
                selectedProfile = selected,
                users = users,
                saves = saves,
                selectedUser = current.selectedUser?.takeIf { id -> users.any { it.id == id } } ?: users.singleOrNull()?.id,
                selectedSaves = current.selectedSaves.filter { id -> saves.any { it.id == id } }.toSet(),
                lowPortsBlocked = blocked,
                rootState = root,
            )
        }
    }

    /** Shows the Magisk / KernelSU / APatch prompt now, before the upload. */
    fun grantRoot() {
        if (ui.requestingRoot) return
        update { it.copy(requestingRoot = true) }
        viewModelScope.launch(Dispatchers.IO) {
            val granted = RootHelper.requestRoot()
            val context = getApplication<Application>()
            if (granted) PortLease.cleanUp(context)
            if (!granted) RootHelper.diagnostics(context).forEach(UploadController::appendLog)
            update {
                it.copy(
                    requestingRoot = false,
                    rootState = if (granted) RootState.GRANTED else RootHelper.state(context),
                    message = if (granted) context.getString(R.string.root_granted) else rootRefusedMessage(context),
                )
            }
        }
    }

    fun selectProfile(hostId: String) {
        update { it.copy(selectedProfile = hostId, selectedUser = null, selectedSaves = emptySet()) }
        refresh()
    }

    fun selectUser(id: String) {
        update { it.copy(selectedUser = id) }
    }

    fun toggleSave(id: Long) {
        update { it.copy(selectedSaves = if (id in it.selectedSaves) it.selectedSaves - id else it.selectedSaves + id) }
    }

    fun onStartClicked() {
        val settings = AppSettings.load(getApplication())
        // Volunteer workers need the GarlicSaves key: say so before anything.
        if (settings.useRemoteOracle && settings.workerKey.isBlank()) {
            update { it.copy(message = getApplication<Application>().getString(R.string.garlic_key_missing)) }
            return
        }
        val blocked = Ports.lowPortsBlocked()
        update { it.copy(lowPortsBlocked = blocked) }
        if (blocked && settings.rootNoticeHidden && settings.uploadWithRoot && RootHelper.state(getApplication()) != RootState.NONE) {
            onDialogRoot(false)
        } else if (blocked && settings.rootNoticeHidden && !settings.uploadWithRoot) {
            onDialogTryWithoutRoot(false)
        } else if (blocked) {
            update { it.copy(showRootDialog = true) }
        } else {
            // The phone lets apps use these ports: no root needed.
            startWithoutRoot()
        }
    }

    private fun startWithoutRoot() {
        if (!PortLease.reserve(UploadService.PORT_HOLDER)) {
            update { it.copy(message = getApplication<Application>().getString(R.string.ports_busy)) }
            return
        }
        UploadController.reset()
        launchService()
    }

    fun onDialogRoot(dontShowAgain: Boolean) {
        persistRootNotice(dontShowAgain, withRoot = true)
        update { it.copy(showRootDialog = false) }
        // The log starts here: what root answers stays readable in it.
        UploadController.reset()
        viewModelScope.launch(Dispatchers.IO) {
            val context = getApplication<Application>()
            if (!PortLease.reserve(UploadService.PORT_HOLDER)) {
                update { it.copy(message = context.getString(R.string.ports_busy)) }
                return@launch
            }
            if (!RootHelper.isRootAvailable()) {
                PortLease.free(UploadService.PORT_HOLDER)
                RootHelper.diagnostics(context).forEach(UploadController::appendLog)
                update { it.copy(message = rootRefusedMessage(context)) }
                return@launch
            }
            // The stock ports when the kernel allows it, else iptables (older kernels).
            val mode = PortLease.open(context, UploadController::appendLog)
            if (mode == null) {
                PortLease.free(UploadService.PORT_HOLDER)
                update { it.copy(message = context.getString(R.string.root_open_failed)) }
                return@launch
            }
            UploadController.portMode = mode
            update { it.copy(rootState = RootState.GRANTED, lowPortsBlocked = false) }
            launchService()
        }
    }

    fun onDialogTryWithoutRoot(dontShowAgain: Boolean) {
        persistRootNotice(dontShowAgain, withRoot = false)
        update { it.copy(showRootDialog = false) }
        startWithoutRoot()
    }

    fun onDialogCancel() {
        update { it.copy(showRootDialog = false) }
    }

    fun stopTransfer() {
        getApplication<Application>().startService(UploadService.stopIntent(getApplication()))
    }

    fun consumeMessage() {
        update { it.copy(message = null) }
    }

    private fun persistRootNotice(hidden: Boolean, withRoot: Boolean) {
        if (!hidden) return
        val context = getApplication<Application>()
        val settings = AppSettings.load(context)
        AppSettings.save(context, settings.copy(rootNoticeHidden = true, uploadWithRoot = withRoot))
    }

    private fun launchService() {
        val context = getApplication<Application>()
        val profile = ui.selectedProfile
        val user = ui.users.firstOrNull { it.id == ui.selectedUser }
        val ids = ui.selectedSaves.sorted()
        val started = profile != null && user != null && ids.isNotEmpty() && runCatching {
            UploadController.setState(UploadState.Preparing)
            context.startForegroundService(UploadService.startIntent(context, Profiles.dir(context, profile), user.id, user.name, ids))
        }.onFailure { UploadController.setState(UploadState.Error(it.message ?: it.javaClass.simpleName)) }.isSuccess
        // Nothing hosts the upload: the ports must not stay open.
        if (!started) {
            UploadController.takePortMode()?.let { mode -> PortLease.close(context, mode) }
            PortLease.free(UploadService.PORT_HOLDER)
        }
    }
}

@Composable
fun UploadScreen(vm: UploadViewModel = viewModel()) {
    val ui = vm.ui
    val uploadState by UploadController.state.collectAsState()
    val uploadLog by UploadController.log.collectAsState()
    val snackbar = LocalSnackbarHostState.current
    LaunchedEffect(Unit) { vm.refresh() }
    LaunchedEffect(ui.message) {
        ui.message?.let {
            snackbar.showSnackbar(it)
            vm.consumeMessage()
        }
    }

    if (ui.showRootDialog) {
        RootNoticeDialog(
            onContinueWithRoot = vm::onDialogRoot,
            onTryWithoutRoot = vm::onDialogTryWithoutRoot,
            onCancel = vm::onDialogCancel,
        )
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (ui.lowPortsBlocked) {
            item { RootBanner(ui.rootState, ui.requestingRoot, onGrant = vm::grantRoot) }
        }

        if (uploadState.isActive()) {
            item {
                SectionCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Outlined.SportsEsports, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        Spacer(Modifier.width(10.dp))
                        Text(
                            stringResource(R.string.upload_instructions),
                            style = MaterialTheme.typography.bodyMedium,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }

        item {
            SectionCard {
                ProfilePicker(
                    profiles = ui.profiles,
                    selected = ui.selectedProfile,
                    onSelect = vm::selectProfile,
                )
            }
        }

        if (ui.users.isNotEmpty()) {
            item {
                SectionCard {
                    Text(stringResource(R.string.upload_pick_user), style = MaterialTheme.typography.titleSmall)
                    ui.users.forEach { user ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .selectable(
                                    selected = ui.selectedUser == user.id,
                                    enabled = !uploadState.isActive(),
                                    onClick = { vm.selectUser(user.id) },
                                ),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(
                                selected = ui.selectedUser == user.id,
                                onClick = { vm.selectUser(user.id) },
                                enabled = !uploadState.isActive(),
                            )
                            // Name above the ID: a long PSN name never pushes the ID off screen.
                            Column(modifier = Modifier.weight(1f)) {
                                Text(user.name, style = MaterialTheme.typography.bodyMedium)
                                Text(
                                    user.id,
                                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
            }
        }

        if (ui.saves.isNotEmpty()) {
            item {
                SectionCard {
                    Text(stringResource(R.string.upload_pick_saves), style = MaterialTheme.typography.titleSmall)
                    ui.saves.forEach { save ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .selectable(
                                    selected = save.id in ui.selectedSaves,
                                    enabled = !uploadState.isActive(),
                                    onClick = { vm.toggleSave(save.id) },
                                )
                                .padding(vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Checkbox(
                                checked = save.id in ui.selectedSaves,
                                onCheckedChange = { vm.toggleSave(save.id) },
                                enabled = !uploadState.isActive(),
                            )
                            Column(modifier = Modifier.weight(1f)) {
                                Text(save.title, style = MaterialTheme.typography.bodyMedium)
                                Text(
                                    "${formatBytes(save.size)} · ${ownerName(ui.users, save.owner)}",
                                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
            }
        } else if (ui.selectedProfile != null || ui.profiles.isEmpty()) {
            item { EmptyState(Icons.Outlined.CloudUpload, stringResource(R.string.upload_empty)) }
        }

        item {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    onClick = vm::onStartClicked,
                    enabled = !uploadState.isActive() && ui.selectedUser != null && ui.selectedSaves.isNotEmpty(),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Icon(Icons.Outlined.CloudUpload, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(stringResource(R.string.upload_start))
                }
                if (uploadState.isActive()) {
                    OutlinedButton(onClick = vm::stopTransfer, modifier = Modifier.fillMaxWidth()) {
                        Text(stringResource(R.string.upload_stop))
                    }
                }
            }
        }

        if (uploadState !is UploadState.Idle || uploadLog.isNotEmpty()) {
            item {
                SectionCard {
                    Text(uploadStateLabel(uploadState), style = MaterialTheme.typography.titleSmall)
                    if (uploadState is UploadState.Done || uploadState is UploadState.Error) {
                        Text(
                            uploadStateMessage(uploadState),
                            style = MaterialTheme.typography.bodySmall,
                            color = if (uploadState is UploadState.Error) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    if (uploadState.isActive()) {
                        LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                    }
                    if (uploadState is UploadState.PowerRequired) {
                        Text(
                            stringResource(R.string.upload_power_body),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        OutlinedButton(onClick = { UploadController.signalPower() }, modifier = Modifier.fillMaxWidth()) {
                            Icon(Icons.Outlined.PowerSettingsNew, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(8.dp))
                            Text(stringResource(R.string.upload_send_power))
                        }
                    }
                    LogView(uploadLog)
                    CopyLogButton(uploadLog)
                }
            }
        }
    }
}

@Composable
private fun uploadStateLabel(state: UploadState): String = when (state) {
    is UploadState.Idle -> stringResource(R.string.upload_state_idle)
    is UploadState.Preparing -> stringResource(R.string.upload_state_preparing)
    is UploadState.Hosting -> stringResource(R.string.upload_state_hosting)
    is UploadState.PowerRequired -> stringResource(R.string.upload_state_power)
    is UploadState.Transferring -> stringResource(R.string.upload_state_transfer)
    is UploadState.WaitingDisconnect -> stringResource(R.string.upload_state_disconnect)
    is UploadState.RebootRequested -> stringResource(R.string.upload_state_reboot)
    is UploadState.Done -> stringResource(R.string.upload_state_done)
    is UploadState.Error -> stringResource(R.string.upload_state_error)
}

private fun uploadStateMessage(state: UploadState): String = when (state) {
    is UploadState.Done -> state.message
    is UploadState.Error -> state.message
    else -> ""
}

/**
 * Ports 1004–1006 are closed to the app. The banner says what to do for each case:
 * no root at all, root present but not granted to the app yet, or root granted.
 */
@Composable
private fun RootBanner(state: RootState, requesting: Boolean, onGrant: () -> Unit) {
    val granted = state == RootState.GRANTED
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = androidx.compose.foundation.shape.RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(
            containerColor = if (granted) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.errorContainer,
        ),
    ) {
        val onColor = if (granted) MaterialTheme.colorScheme.onSecondaryContainer else MaterialTheme.colorScheme.onErrorContainer
        androidx.compose.foundation.layout.Column(modifier = Modifier.padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Outlined.Shield, contentDescription = null, tint = onColor)
                Spacer(Modifier.width(12.dp))
                Text(
                    stringResource(
                        when (state) {
                            RootState.GRANTED -> R.string.upload_banner_root_granted
                            RootState.NOT_GRANTED -> R.string.upload_banner_root_found
                            RootState.NONE -> R.string.upload_banner
                        },
                    ),
                    style = MaterialTheme.typography.bodyMedium,
                    color = onColor,
                    modifier = Modifier.weight(1f),
                )
            }
            if (!granted) {
                Spacer(Modifier.height(10.dp))
                androidx.compose.material3.Button(
                    onClick = onGrant,
                    enabled = !requesting,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(stringResource(if (requesting) R.string.root_requesting else R.string.root_grant))
                }
            }
        }
    }
}

/** Where to allow root, by root manager: KernelSU and APatch never show a popup. */
internal fun rootRefusedMessage(context: Context): String = when (val manager = RootManager.installed(context)) {
    RootManager.MAGISK -> context.getString(R.string.root_denied_magisk)
    null -> context.getString(R.string.root_not_available)
    else -> context.getString(R.string.root_denied_manual, manager.label)
}
