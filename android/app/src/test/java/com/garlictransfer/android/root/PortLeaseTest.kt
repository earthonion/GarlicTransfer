package com.garlictransfer.android.root

import android.net.wifi.WifiManager
import com.garlictransfer.android.session.TransferLocks
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// An upload and a pairing never open the PS5 ports at the same time.
class PortLeaseTest {
    @Test
    fun onlyOneTransferHoldsThePortsAndOnlyItsOwnerGivesThemBack() {
        assertTrue(PortLease.isFree())
        assertTrue(PortLease.reserve("upload"))
        assertFalse(PortLease.reserve("pairing"))
        // The end of the last upload is not over yet: a second one waits too.
        assertFalse(PortLease.reserve("upload"))
        PortLease.free("pairing")
        assertFalse(PortLease.isFree())
        PortLease.free("upload")
        assertTrue(PortLease.reserve("pairing"))
        PortLease.free("pairing")
        assertTrue(PortLease.isFree())
    }

    @Test
    @Suppress("DEPRECATION")
    fun theWifiLockWorksWithTheScreenOff() {
        assertEquals(WifiManager.WIFI_MODE_FULL_HIGH_PERF, TransferLocks.wifiMode(26))
        assertEquals(WifiManager.WIFI_MODE_FULL_HIGH_PERF, TransferLocks.wifiMode(33))
        assertEquals(WifiManager.WIFI_MODE_FULL_LOW_LATENCY, TransferLocks.wifiMode(34))
    }
}
