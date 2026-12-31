package com.chuckvlix.kaizenflow

import com.chuckvlix.kaizenflow.data.Formatters
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FormattersTest {
    @Test
    fun formatsAndClampsMinutes() {
        assertEquals("00:00", Formatters.formatMinute(-10))
        assertEquals("09:30", Formatters.formatMinute(570))
        assertEquals("24:00", Formatters.formatMinute(1500))
    }

    @Test
    fun parsesValidAndRejectsInvalidTimeInputs() {
        assertEquals(0, Formatters.parseTimeInput("00:00"))
        assertEquals(570, Formatters.parseTimeInput("9:30"))
        assertEquals(1440, Formatters.parseTimeInput("24:00"))
        assertNull(Formatters.parseTimeInput("24:01"))
        assertNull(Formatters.parseTimeInput("25:00"))
        assertNull(Formatters.parseTimeInput("12:60"))
        assertNull(Formatters.parseTimeInput("bad"))
    }

    @Test
    fun addsDaysAcrossMonthAndYearBoundaries() {
        assertEquals("2027-01-01", Formatters.addDaysLocal("2026-12-31", 1))
        assertEquals("2026-12-28", Formatters.addDaysLocal("2026-12-31", -3))
    }

    @Test
    fun formatsCompactDurationsAndPercentages() {
        assertEquals("45m", Formatters.formatMinutesCompact(45))
        assertEquals("2h", Formatters.formatMinutesCompact(120))
        assertEquals("1h 30m", Formatters.formatMinutesCompact(90))
        assertEquals("75%", Formatters.formatPercent(0.754))
        assertEquals("100%", Formatters.formatPercent(1.4))
    }
}
