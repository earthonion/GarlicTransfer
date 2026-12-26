package com.garlictransfer.android

import android.Manifest
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.LaunchedEffect
import com.garlictransfer.android.root.PortLease
import com.garlictransfer.android.ui.GarlicApp
import com.topjohnwu.superuser.Shell
import kotlin.concurrent.thread

class MainActivity : ComponentActivity() {
    companion object {
        init {
            // 30 s to answer the Magisk / KernelSU / APatch prompt (libsu's default is 20 s).
            Shell.setDefaultBuilder(Shell.Builder.create().setTimeout(30))
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        // targetSdk 35 draws behind the system
        // bars on Android 15; the same on older versions, and the Scaffold
        // (top bar, navigation bar) keeps the content clear of them.
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        // Ports a killed app left open with root (never asks for root by itself).
        if (savedInstanceState == null) thread(name = "gt-ports") { runCatching { PortLease.cleanUp(applicationContext) } }
        setContent {
            GarlicApp()
            if (Build.VERSION.SDK_INT >= 33) {
                val permission = rememberLauncherForActivityResult(
                    ActivityResultContracts.RequestPermission(),
                ) { }
                LaunchedEffect(Unit) { permission.launch(Manifest.permission.POST_NOTIFICATIONS) }
            }
        }
    }
}
