package com.chuckvlix.kaizenflow

import com.chuckvlix.kaizenflow.data.AppLocale
import com.chuckvlix.kaizenflow.data.SharedStrings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class SharedStringsTest {
    private fun parseFlatJson(file: File): Map<String, String> {
        val text = file.readText()
        val entryRegex = Regex(""""([^"]+)"\s*:\s*"((?:\\.|[^"\\])*)"""")
        val map = LinkedHashMap<String, String>()
        for (match in entryRegex.findAll(text)) {
            val key = match.groupValues[1]
            val value = match.groupValues[2]
                .replace("\\\"", "\"")
                .replace("\\\\", "\\")
                .replace("\\n", "\n")
            map[key] = value
        }
        return map
    }

    private fun resolveStringsDir(): File {
        val candidates = listOf(
            File("../../../shared/strings"),
            File("../../shared/strings"),
            File("../shared/strings"),
        )
        return candidates.first { it.isDirectory }
    }

    @Test
    fun enAndEsCatalogsHaveIdenticalSortedKeysAndInterpolate() {
        val dir = resolveStringsDir()
        val enMap = parseFlatJson(File(dir, "en.json"))
        val esMap = parseFlatJson(File(dir, "es.json"))

        assertTrue("en.json must not be empty", enMap.isNotEmpty())
        assertEquals(enMap.keys.sorted(), esMap.keys.sorted())

        val catalog = SharedStrings.fromMaps(enMap, esMap)
        assertEquals("4 blocks", catalog.get(AppLocale.EN, "today.blockCountMany", mapOf("count" to 4)))
        assertEquals("4 bloques", catalog.get(AppLocale.ES, "today.blockCountMany", mapOf("count" to 4)))
        assertEquals("Today", catalog.get(AppLocale.EN, "nav.today"))
        assertEquals("Ajustes", catalog.get(AppLocale.ES, "nav.settings"))
    }
}
