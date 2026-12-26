package com.garlictransfer.android.ui.screens

import android.app.Application
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewmodel.compose.viewModel
import com.garlictransfer.android.R
import com.garlictransfer.android.settings.AppSettings
import com.garlictransfer.android.settings.DeviceAuth
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.garlictransfer.android.ui.LocalSnackbarHostState
import com.garlictransfer.android.ui.components.SectionCard

class SettingsViewModel(application: Application) : AndroidViewModel(application) {
    var useRemoteOracle by mutableStateOf(true)
    var serverUrl by mutableStateOf("")
    var workerKey by mutableStateOf("")
    var oracleHost by mutableStateOf("")
    var oraclePort by mutableStateOf("")
    var hardware by mutableStateOf("0")
    var preferIpv6 by mutableStateOf(false)
    var pairWaitMinutes by mutableStateOf(5)
    var systemVersion by mutableStateOf("")
    var savedTick by mutableStateOf(false)
    var authorizedUser by mutableStateOf("")
    var authCode by mutableStateOf<DeviceAuth.Pending?>(null)
    var authMessage by mutableStateOf<String?>(null)
    private var authJob: Job? = null

    init {
        val settings = AppSettings.load(application)
        useRemoteOracle = settings.useRemoteOracle
        serverUrl = settings.serverUrl
        workerKey = settings.workerKey
        oracleHost = settings.oracleHost
        oraclePort = settings.oraclePort.toString()
        hardware = settings.hardware.toString()
        preferIpv6 = settings.preferIpv6
        pairWaitMinutes = settings.pairWaitMinutes
        systemVersion = settings.systemVersion
        authorizedUser = settings.authorizedUser
    }

    // GarlicSaves authorization: show the code, open the approval page, poll
    // until the worker key arrives, then keep it in the settings.
    fun authorize(openLink: (String) -> Unit) {
        if (authJob?.isActive == true) return
        val server = serverUrl.trim().ifEmpty { "https://garlicsaves.com" }
        authMessage = null
        authJob = viewModelScope.launch {
            try {
                val pending = withContext(Dispatchers.IO) { DeviceAuth.start(server) }
                authCode = pending
                runCatching { openLink(pending.verificationUri) }
                var credentials: DeviceAuth.Credentials? = null
                while (credentials == null) {
                    if (System.currentTimeMillis() > pending.expiresAtMs) throw IllegalStateException("The code expired. Try again.")
                    delay(pending.intervalMs)
                    credentials = withContext(Dispatchers.IO) { DeviceAuth.poll(server, pending) }
                }
                workerKey = credentials.workerKey
                authorizedUser = credentials.authorizedUser
                val context = getApplication<Application>()
                AppSettings.save(context, AppSettings.load(context).copy(
                    serverUrl = server, workerKey = credentials.workerKey, installationId = credentials.installationId,
                    authorizedUser = credentials.authorizedUser,
                ))
                authMessage = context.getString(R.string.settings_authorized)
            } catch (failure: kotlinx.coroutines.CancellationException) {
                throw failure
            } catch (failure: Exception) {
                authMessage = failure.message ?: failure.javaClass.simpleName
            } finally {
                authCode = null
            }
        }
    }

    fun cancelAuthorization() {
        authJob?.cancel()
        authJob = null
        authCode = null
    }

    fun save() {
        // GarlicTransfer Enhanced 0.5.5: from the saved settings, so the
        // values this screen does not show (log details…) stay.
        AppSettings.save(
            getApplication(),
            AppSettings.load(getApplication()).copy(
                useRemoteOracle = useRemoteOracle,
                serverUrl = serverUrl.trim(),
                workerKey = workerKey.trim(),
                oracleHost = oracleHost.trim(),
                oraclePort = oraclePort.trim().toIntOrNull()?.takeIf { it in 1..65535 } ?: 9022,
                hardware = hardware.trim().toIntOrNull()?.coerceIn(0, 3) ?: 0,
                preferIpv6 = preferIpv6,
                pairWaitMinutes = pairWaitMinutes,
                systemVersion = systemVersion.trim().ifEmpty { "14200007" },
                authorizedUser = authorizedUser,
            ),
        )
        savedTick = true
    }

    fun consumeSaved() {
        savedTick = false
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SettingsScreen(vm: SettingsViewModel = viewModel()) {
    val snackbar = LocalSnackbarHostState.current
    val savedText = stringResource(R.string.settings_saved)
    LaunchedEffect(vm.savedTick) {
        if (vm.savedTick) {
            snackbar.showSnackbar(savedText)
            vm.consumeSaved()
        }
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            SectionCard {
                Text(stringResource(R.string.settings_title), style = MaterialTheme.typography.titleMedium)
                SettingsToggle(
                    label = stringResource(R.string.settings_remote_oracle),
                    checked = vm.useRemoteOracle,
                    onChange = { vm.useRemoteOracle = it },
                )
                SettingsField(
                    value = vm.serverUrl,
                    onChange = { vm.serverUrl = it },
                    label = stringResource(R.string.settings_server_url),
                    enabled = vm.useRemoteOracle,
                )
                AuthorizationBlock(vm)
                SettingsField(
                    value = vm.workerKey,
                    onChange = { vm.workerKey = it },
                    label = stringResource(R.string.settings_worker_key),
                    enabled = vm.useRemoteOracle,
                    secret = true,
                )
            }
        }
        item {
            SectionCard {
                SettingsField(
                    value = vm.oracleHost,
                    onChange = { vm.oracleHost = it },
                    label = stringResource(R.string.settings_oracle_host),
                    enabled = !vm.useRemoteOracle,
                )
                SettingsField(
                    value = vm.oraclePort,
                    onChange = { vm.oraclePort = it.filter(Char::isDigit) },
                    label = stringResource(R.string.settings_oracle_port),
                    enabled = !vm.useRemoteOracle,
                    numeric = true,
                )
            }
        }
        item {
            SectionCard {
                SettingsField(
                    value = vm.hardware,
                    onChange = { vm.hardware = it.filter(Char::isDigit).take(1) },
                    label = stringResource(R.string.settings_hardware),
                    numeric = true,
                )
                SettingsField(
                    value = vm.systemVersion,
                    onChange = { vm.systemVersion = it },
                    label = stringResource(R.string.settings_system_version),
                )
                SettingsToggle(
                    label = stringResource(R.string.settings_prefer_ipv6),
                    checked = vm.preferIpv6,
                    onChange = { vm.preferIpv6 = it },
                )
                // GarlicTransfer Enhanced 0.5.5: how long pairing waits (5 to 30 minutes).
                Text(stringResource(R.string.settings_pair_wait), style = MaterialTheme.typography.bodyMedium)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    AppSettings.PAIR_WAIT_CHOICES.forEach { minutes ->
                        FilterChip(
                            selected = vm.pairWaitMinutes == minutes,
                            onClick = { vm.pairWaitMinutes = minutes },
                            label = { Text(stringResource(R.string.settings_pair_wait_minutes, minutes)) },
                        )
                    }
                }
                Text(
                    stringResource(R.string.settings_pair_wait_hint),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Button(onClick = vm::save, modifier = Modifier.fillMaxWidth()) {
                    Text(stringResource(R.string.settings_save))
                }
            }
        }
    }
}

@Composable
private fun SettingsField(
    value: String,
    onChange: (String) -> Unit,
    label: String,
    enabled: Boolean = true,
    secret: Boolean = false,
    numeric: Boolean = false,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onChange,
        modifier = Modifier.fillMaxWidth(),
        label = { Text(label, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis) },
        singleLine = true,
        enabled = enabled,
        textStyle = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
        visualTransformation = if (secret) PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
        keyboardOptions = if (numeric) KeyboardOptions(keyboardType = KeyboardType.Number) else KeyboardOptions.Default,
    )
}

@Composable
private fun SettingsToggle(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(label, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
        Switch(checked = checked, onCheckedChange = onChange)
    }
}

@Composable
private fun AuthorizationBlock(vm: SettingsViewModel) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val open: (String) -> Unit = { link ->
        // A phone without a browser: the code and the site stay on the screen.
        runCatching {
            context.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(link))
                .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
        }.onFailure { vm.authMessage = link }
    }
    val pending = vm.authCode
    androidx.compose.foundation.layout.Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            if (vm.workerKey.isNotBlank()) {
                if (vm.authorizedUser.isNotBlank()) stringResource(R.string.settings_authorized_as, vm.authorizedUser)
                else stringResource(R.string.settings_has_key)
            } else stringResource(R.string.settings_not_authorized),
            style = MaterialTheme.typography.bodyMedium,
            color = if (vm.workerKey.isNotBlank()) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (pending != null) {
            Text(stringResource(R.string.settings_auth_code_hint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(pending.userCode, style = MaterialTheme.typography.headlineSmall.copy(fontFamily = FontFamily.Monospace))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                androidx.compose.material3.OutlinedButton(onClick = { open(pending.verificationUri) }, modifier = Modifier.weight(1f)) {
                    Text(stringResource(R.string.settings_auth_open), maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
                }
                androidx.compose.material3.TextButton(onClick = vm::cancelAuthorization) { Text(stringResource(R.string.cancel)) }
            }
            androidx.compose.material3.LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
        } else {
            androidx.compose.material3.FilledTonalButton(
                onClick = { vm.authorize(open) },
                enabled = vm.useRemoteOracle,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(stringResource(if (vm.workerKey.isBlank()) R.string.settings_authorize else R.string.settings_authorize_again))
            }
        }
        vm.authMessage?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
    }
}
