package com.chuckvlix.kaizenflow.data

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt

/** Pure Kotlin date, time, and label helpers aligned with `apps/web/src/format.ts`. */
object Formatters {
    val BLOCK_COLORS: List<String> = listOf(
        "default",
        "obsidian",
        "slate",
        "stone",
        "steel",
        "sage",
        "sand",
    )

    val FRICTION_TAGS: List<String> = listOf(
        "unexpected_errand",
        "low_energy",
        "block_too_long",
        "urgent_deadline",
        "interruption",
        "overestimated",
    )

    val BLOCK_CATEGORIES: List<String> = listOf(
        "deep_work",
        "study",
        "exercise",
        "rest",
        "custom",
    )

    private val TIME_REGEX = Regex("""^(\d{1,2}):(\d{2})$""")

    fun formatMinute(minute: Int): String {
        val clamped = minute.coerceIn(0, 1440)
        val h = clamped / 60
        val m = clamped % 60
        return "%02d:%02d".format(Locale.US, h, m)
    }

    fun parseTimeInput(raw: String): Int? {
        val match = TIME_REGEX.matchEntire(raw.trim()) ?: return null
        val h = match.groupValues[1].toIntOrNull() ?: return null
        val m = match.groupValues[2].toIntOrNull() ?: return null
        if (h == 24 && m == 0) return 1440
        if (h !in 0..23 || m !in 0..59) return null
        return h * 60 + m
    }

    fun localDateKey(date: LocalDate = LocalDate.now()): String =
        "%04d-%02d-%02d".format(Locale.US, date.year, date.monthValue, date.dayOfMonth)

    fun addDaysLocal(dateKey: String, delta: Long): String {
        val date = LocalDate.parse(dateKey)
        return localDateKey(date.plusDays(delta))
    }

    fun localUtcOffsetMinutes(zone: ZoneId = ZoneId.systemDefault()): Int =
        zone.rules.getOffset(Instant.now()).totalSeconds / 60

    fun formatMinutesCompact(minutes: Int): String {
        if (minutes < 60) return "${minutes}m"
        val h = minutes / 60
        val m = minutes % 60
        return if (m == 0) "${h}h" else "${h}h ${m}m"
    }

    fun formatDateHeading(dateKey: String, locale: AppLocale): String {
        val date = LocalDate.parse(dateKey)
        val jLocale = if (locale == AppLocale.ES) Locale.forLanguageTag("es-ES") else Locale.US
        val formatter = DateTimeFormatter.ofPattern("EEE, MMM d", jLocale)
        return date.format(formatter)
    }

    fun formatLastSynced(epochMs: Long, locale: AppLocale): String {
        if (epochMs <= 0L) return ""
        val jLocale = if (locale == AppLocale.ES) Locale.forLanguageTag("es-ES") else Locale.US
        val zoned = Instant.ofEpochMilli(epochMs).atZone(ZoneId.systemDefault())
        return zoned.format(DateTimeFormatter.ofPattern("MMM d, HH:mm", jLocale))
    }

    fun formatPercent(ratio: Double): String = "${(ratio.coerceIn(0.0, 1.0) * 100.0).roundToInt()}%"

    fun weekdayLabels(strings: SharedStrings, locale: AppLocale): List<String> = listOf(
        strings.get(locale, "modeDetail.sun"),
        strings.get(locale, "modeDetail.mon"),
        strings.get(locale, "modeDetail.tue"),
        strings.get(locale, "modeDetail.wed"),
        strings.get(locale, "modeDetail.thu"),
        strings.get(locale, "modeDetail.fri"),
        strings.get(locale, "modeDetail.sat"),
    )

    fun formatWeekdays(weekdays: ByteArray, strings: SharedStrings, locale: AppLocale): String {
        if (weekdays.isEmpty()) return strings.get(locale, "common.none")
        val labels = weekdayLabels(strings, locale)
        return weekdays.joinToString(", ") { day -> labels.getOrElse(day.toInt()) { day.toString() } }
    }

    fun frictionLabel(tag: String, strings: SharedStrings, locale: AppLocale): String =
        strings.get(locale, "friction.$tag")

    fun categoryLabel(category: String, strings: SharedStrings, locale: AppLocale): String =
        strings.get(locale, "cat.$category")

    fun colorLabel(color: String, strings: SharedStrings, locale: AppLocale): String =
        strings.get(locale, "color.$color")
}
