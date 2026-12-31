package com.chuckvlix.kaizenflow.data

import android.content.Context

enum class ThemeChoice(val storageValue: String) {
    SYSTEM("system"),
    LIGHT("light"),
    DARK("dark"),
    ;

    companion object {
        fun parse(raw: String?): ThemeChoice = when (raw) {
            "light" -> LIGHT
            "dark" -> DARK
            else -> SYSTEM
        }
    }
}

object ThemePreferences {
    private const val PREFS_NAME = "kaizen_prefs"
    private const val KEY_THEME = "theme_choice"

    fun load(context: Context): ThemeChoice {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return ThemeChoice.parse(prefs.getString(KEY_THEME, null))
    }

    fun save(context: Context, choice: ThemeChoice) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_THEME, choice.storageValue)
            .apply()
    }
}
