package com.chuckvlix.kaizenflow.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import com.chuckvlix.kaizenflow.data.ThemeChoice

val LocalIsDarkTheme = staticCompositionLocalOf { false }

private val LightColors = lightColorScheme(
    primary = KaizenPalette.LightActionPrimary,
    onPrimary = KaizenPalette.LightInkOnAction,
    secondary = KaizenPalette.LightTextSecondary,
    onSecondary = KaizenPalette.LightCard,
    background = KaizenPalette.LightCanvas,
    onBackground = KaizenPalette.LightTextPrimary,
    surface = KaizenPalette.LightCard,
    onSurface = KaizenPalette.LightTextPrimary,
    surfaceVariant = KaizenPalette.LightSubtle,
    onSurfaceVariant = KaizenPalette.LightTextSecondary,
    outline = KaizenPalette.LightBorderSubtle,
    outlineVariant = KaizenPalette.LightBorderDashed,
    error = KaizenPalette.LightSignalRed,
    onError = KaizenPalette.LightCard,
    errorContainer = KaizenPalette.LightSignalRedSoft,
    onErrorContainer = KaizenPalette.LightSignalRed,
)

private val DarkColors = darkColorScheme(
    primary = KaizenPalette.DarkActionPrimary,
    onPrimary = KaizenPalette.DarkInkOnAction,
    secondary = KaizenPalette.DarkTextSecondary,
    onSecondary = KaizenPalette.DarkCard,
    background = KaizenPalette.DarkCanvas,
    onBackground = KaizenPalette.DarkTextPrimary,
    surface = KaizenPalette.DarkCard,
    onSurface = KaizenPalette.DarkTextPrimary,
    surfaceVariant = KaizenPalette.DarkSubtle,
    onSurfaceVariant = KaizenPalette.DarkTextSecondary,
    outline = KaizenPalette.DarkBorderSubtle,
    outlineVariant = KaizenPalette.DarkBorderDashed,
    error = KaizenPalette.DarkSignalRed,
    onError = KaizenPalette.DarkCard,
    errorContainer = KaizenPalette.DarkSignalRedSoft,
    onErrorContainer = KaizenPalette.DarkSignalRed,
)

@Composable
fun KaizenTheme(
    themeChoice: ThemeChoice,
    content: @Composable () -> Unit,
) {
    val isDark = when (themeChoice) {
        ThemeChoice.SYSTEM -> isSystemInDarkTheme()
        ThemeChoice.LIGHT -> false
        ThemeChoice.DARK -> true
    }

    CompositionLocalProvider(LocalIsDarkTheme provides isDark) {
        MaterialTheme(
            colorScheme = if (isDark) DarkColors else LightColors,
            typography = KaizenTypography,
            content = content,
        )
    }
}
