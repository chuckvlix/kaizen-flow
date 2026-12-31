package com.chuckvlix.kaizenflow

import com.chuckvlix.kaizenflow.data.AppLocale
import com.chuckvlix.kaizenflow.data.ThemeChoice
import com.chuckvlix.kaizenflow.sync.WorkerSyncPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SyncDirectiveMappingTest {
    @Test
    fun parsesThemeChoicesSafely() {
        assertEquals(ThemeChoice.LIGHT, ThemeChoice.parse("light"))
        assertEquals(ThemeChoice.DARK, ThemeChoice.parse("dark"))
        assertEquals(ThemeChoice.SYSTEM, ThemeChoice.parse("system"))
        assertEquals(ThemeChoice.SYSTEM, ThemeChoice.parse("unknown"))
        assertEquals(ThemeChoice.SYSTEM, ThemeChoice.parse(null))
    }

    @Test
    fun mapsSystemLocaleCodesToSupportedCatalogs() {
        assertEquals(AppLocale.ES, AppLocale.fromCode("es"))
        assertEquals(AppLocale.ES, AppLocale.fromCode("es-AR"))
        assertEquals(AppLocale.EN, AppLocale.fromCode("en-US"))
        assertEquals(AppLocale.EN, AppLocale.fromCode("fr"))
        assertEquals(AppLocale.EN, AppLocale.fromCode(null))
    }

    @Test
    fun retriesWorkerOnAnySyncErrorAndClampsTimerDelays() {
        assertTrue(WorkerSyncPolicy.shouldRetryWorker(hadError = true))
        assertFalse(WorkerSyncPolicy.shouldRetryWorker(hadError = false))
        assertEquals(2_000L, WorkerSyncPolicy.clampScheduleDelayMs(null))
        assertEquals(1_000L, WorkerSyncPolicy.clampScheduleDelayMs(0L))
        assertEquals(1_000L, WorkerSyncPolicy.clampScheduleDelayMs(-500L))
        assertEquals(5_500L, WorkerSyncPolicy.clampScheduleDelayMs(5_500L))
    }
}
