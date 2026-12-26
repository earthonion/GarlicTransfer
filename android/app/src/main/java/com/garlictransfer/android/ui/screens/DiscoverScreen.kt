package com.garlictransfer.android.ui.screens

import android.app.Application
import android.content.Context
import android.net.wifi.WifiManager
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.HelpOutline
import androidx.compose.material.icons.outlined.SportsEsports
import androidx.compose.material.icons.outlined.WifiTethering
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.garlictransfer.android.R
import com.garlictransfer.android.ui.components.EmptyState
import com.garlictransfer.android.ui.components.SectionCard
import com.garlictransfer.core.DiscoveredConsole
import com.garlictransfer.core.ddp.Ddp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class DiscoverUiState(
    val searching: Boolean = false,
    val sweeping: Boolean = false,
    val consoles: List<DiscoveredConsole> = emptyList(),
    val manualIp: String = "",
    val searchedOnce: Boolean = false,
    val error: String? = null,
)

class DiscoverViewModel(application: Application) : AndroidViewModel(application) {
    var ui by mutableStateOf(DiscoverUiState())
        private set

    fun updateManualIp(value: String) {
        // Many number keyboards only have a comma (French, German, Spanish…).
        ui = ui.copy(manualIp = value.replace(',', '.').filterNot(Char::isWhitespace))
    }

    /**
     * Broadcast first, plus a unicast probe to every PS5 found before. When nothing answers
     * (a phone VM behind NAT, a router that drops broadcasts), each address of the local
     * subnet — and the usual home subnets behind a VM NAT — gets a unicast probe, so the
     * PS5 is found without typing its IP. A PS5 that answers is remembered for next time.
     */
    fun discover(target: String? = null) {
        if (ui.searching) return
        val context = getApplication<Application>()
        viewModelScope.launch {
            ui = ui.copy(searching = true, sweeping = false, error = null)
            try {
                val found = withContext(Dispatchers.IO) {
                    withMulticastLock {
                        if (!target.isNullOrBlank()) {
                            Ddp.discover(timeoutMs = 3000, routes = listOf("" to target.trim()))
                        } else {
                            val known = KnownConsoles.load(context)
                            val first = (Ddp.discover(timeoutMs = 3000) + Ddp.discoverHosts(known, timeoutMs = 1500))
                                .distinctBy { it.host }
                            first.ifEmpty {
                                ui = ui.copy(sweeping = true)
                                Ddp.discoverHosts(Ddp.sweepTargets(KnownConsoles.localIpv4()), timeoutMs = 3000)
                            }
                        }
                    }
                }
                KnownConsoles.remember(context, found.map { it.host })
                val merged = (ui.consoles + found).distinctBy { it.host }
                ui = ui.copy(searching = false, sweeping = false, consoles = merged, searchedOnce = true)
            } catch (failure: Exception) {
                ui = ui.copy(searching = false, sweeping = false, searchedOnce = true, error = failure.message ?: "discovery failed")
            }
        }
    }

    private fun <T> withMulticastLock(block: () -> T): T {
        val wifi = getApplication<Application>().getSystemService(Context.WIFI_SERVICE) as? WifiManager
        val lock = wifi?.createMulticastLock("garlic-discovery")
        return try {
            lock?.acquire()
            block()
        } finally {
            runCatching { if (lock?.isHeld == true) lock.release() }
        }
    }
}

@Composable
fun DiscoverScreen(onOpenConsole: (DiscoveredConsole) -> Unit, onOpenHelp: () -> Unit = {}, vm: DiscoverViewModel = viewModel()) {
    val ui = vm.ui
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            SectionCard {
                Text(stringResource(R.string.discover_title), style = MaterialTheme.typography.titleMedium)
                FilledTonalButton(
                    onClick = { vm.discover() },
                    enabled = !ui.searching,
                    modifier = Modifier.fillMaxWidth(),
                    colors = androidx.compose.material3.ButtonDefaults.filledTonalButtonColors(
                        containerColor = MaterialTheme.colorScheme.primaryContainer,
                        contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                    ),
                ) {
                    if (ui.searching) {
                        CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                    } else {
                        Icon(Icons.Outlined.WifiTethering, contentDescription = null, modifier = Modifier.size(18.dp))
                    }
                    Spacer(Modifier.width(10.dp))
                    Text(
                        stringResource(
                            when {
                                ui.sweeping -> R.string.discover_sweeping
                                ui.searching -> R.string.discover_searching
                                else -> R.string.discover_button
                            },
                        ),
                    )
                }
                // Large text or a small screen: the button goes under the field.
                val stacked = LocalDensity.current.fontScale > 1.15f || LocalConfiguration.current.screenWidthDp < 340
                val address: @Composable (Modifier) -> Unit = { modifier ->
                    OutlinedTextField(
                        value = ui.manualIp,
                        onValueChange = vm::updateManualIp,
                        modifier = modifier,
                        label = { Text(stringResource(R.string.discover_manual_hint), maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis) },
                        singleLine = true,
                        textStyle = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    )
                }
                val add: @Composable (Modifier) -> Unit = { modifier ->
                    Button(
                        onClick = { vm.discover(ui.manualIp) },
                        enabled = !ui.searching && ui.manualIp.isNotBlank(),
                        modifier = modifier,
                    ) {
                        Text(stringResource(R.string.discover_manual_add))
                    }
                }
                if (stacked) {
                    address(Modifier.fillMaxWidth())
                    add(Modifier.fillMaxWidth())
                } else {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        address(Modifier.weight(1f))
                        add(Modifier)
                    }
                }
            }
        }
        if (ui.searching) {
            item { LinearProgressIndicator(modifier = Modifier.fillMaxWidth()) }
        }
        items(ui.consoles, key = { it.host }) { console ->
            ConsoleCard(console = console, onClick = { onOpenConsole(console) })
        }
        if (ui.consoles.isEmpty()) {
            item {
                androidx.compose.material3.TextButton(onClick = onOpenHelp, modifier = Modifier.fillMaxWidth()) {
                    Icon(androidx.compose.material.icons.Icons.AutoMirrored.Outlined.HelpOutline, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(stringResource(R.string.help_discover_link))
                }
            }
        }
        if (!ui.searching && ui.consoles.isEmpty()) {
            item {
                EmptyState(
                    Icons.Outlined.SportsEsports,
                    stringResource(if (ui.searchedOnce) R.string.discover_none_found else R.string.discover_empty),
                )
            }
        }
        ui.error?.let { error ->
            item {
                SectionCard {
                    Text(error, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
    }
}

@Composable
private fun ConsoleCard(console: DiscoveredConsole, onClick: () -> Unit) {
    SectionCard(onClick = onClick) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(
                Icons.Outlined.SportsEsports,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
                modifier = Modifier.size(28.dp),
            )
            Spacer(Modifier.width(12.dp))
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(console.name, style = MaterialTheme.typography.titleMedium)
                Text(
                    console.host,
                    style = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            Column {
                Text(stringResource(R.string.discover_firmware), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(console.firmware, style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace))
            }
            Column {
                Text(stringResource(R.string.discover_host_id), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(console.hostId, style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace))
            }
        }
    }
}

/** PS5 addresses that answered before, and this device's IPv4 addresses. */
object KnownConsoles {
    private const val PREFS = "known_consoles"
    private const val KEY = "hosts"
    private const val LIMIT = 8

    fun load(context: Context): List<String> =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "")
            .orEmpty().split(',').map { it.trim() }.filter { it.isNotEmpty() }

    fun remember(context: Context, hosts: List<String>) {
        if (hosts.isEmpty()) return
        val merged = (hosts + load(context)).distinct().take(LIMIT)
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, merged.joinToString(",")).apply()
    }

    fun localIpv4(): List<String> = runCatching {
        java.net.NetworkInterface.getNetworkInterfaces().toList()
            .filter { it.isUp && !it.isLoopback }
            .flatMap { it.inetAddresses.toList() }
            .filterIsInstance<java.net.Inet4Address>()
            .mapNotNull { it.hostAddress }
    }.getOrDefault(emptyList())
}
