package com.chuckvlix.kaizenflow

import com.chuckvlix.kaizenflow.data.AppLocale
import com.chuckvlix.kaizenflow.data.ThemeChoice
import org.junit.Assert.assertEquals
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
}
