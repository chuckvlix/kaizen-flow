package com.chuckvlix.kaizenflow.data

import android.content.Context
import android.content.res.AssetManager
import org.json.JSONObject
import java.util.Locale

enum class AppLocale(val code: String) {
    EN("en"),
    ES("es"),
    ;

    companion object {
        fun fromCode(raw: String?): AppLocale =
            if (raw?.lowercase(Locale.ROOT)?.startsWith("es") == true) ES else EN
    }
}

/**
 * Runtime loader for the monorepo's shared `shared/strings/en.json` and `es.json` catalogs.
 */
class SharedStrings private constructor(
    private val dictionaries: Map<AppLocale, Map<String, String>>,
) {
    fun get(locale: AppLocale, key: String, params: Map<String, Any> = emptyMap()): String {
        val dict = dictionaries[locale] ?: dictionaries[AppLocale.EN].orEmpty()
        var value = dict[key] ?: dictionaries[AppLocale.EN]?.get(key) ?: key
        for ((paramKey, paramValue) in params) {
            value = value.replace("{$paramKey}", paramValue.toString())
        }
        return value
    }

    fun keys(locale: AppLocale): List<String> =
        dictionaries[locale]?.keys?.sorted().orEmpty()

    companion object {
        private const val PREFS_NAME = "kaizen_prefs"
        private const val KEY_LOCALE = "locale"

        fun fromAssets(assets: AssetManager): SharedStrings {
            val en = parseJson(assets.open("en.json").bufferedReader().use { it.readText() })
            val es = parseJson(assets.open("es.json").bufferedReader().use { it.readText() })
            return SharedStrings(mapOf(AppLocale.EN to en, AppLocale.ES to es))
        }

        /** Pure-JVM factory for unit tests without Android AssetManager. */
        fun fromMaps(en: Map<String, String>, es: Map<String, String>): SharedStrings =
            SharedStrings(mapOf(AppLocale.EN to en, AppLocale.ES to es))

        private fun parseJson(raw: String): Map<String, String> {
            val obj = JSONObject(raw)
            val map = LinkedHashMap<String, String>(obj.length())
            val keys = obj.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                map[key] = obj.getString(key)
            }
            return map
        }

        fun loadLocale(context: Context): AppLocale {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val saved = prefs.getString(KEY_LOCALE, null)
            return if (saved != null) {
                AppLocale.fromCode(saved)
            } else {
                AppLocale.fromCode(Locale.getDefault().language)
            }
        }

        fun saveLocale(context: Context, locale: AppLocale) {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_LOCALE, locale.code)
                .apply()
        }
    }
}
