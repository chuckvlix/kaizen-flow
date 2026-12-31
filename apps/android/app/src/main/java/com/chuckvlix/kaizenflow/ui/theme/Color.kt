package com.chuckvlix.kaizenflow.ui.theme

import androidx.compose.ui.graphics.Color

// Operational Minimalism palette mirrored from apps/web/src/styles/tokens.css
object KaizenPalette {
    val LightCanvas = Color(0xFFF2F3F5)
    val LightCard = Color(0xFFFFFFFF)
    val LightSubtle = Color(0xFFE9EBEE)
    val LightBorderSubtle = Color(0xFFE2E5E9)
    val LightBorderDashed = Color(0xFFC6CBD3)
    val LightTextPrimary = Color(0xFF111214)
    val LightTextSecondary = Color(0xFF5E626A)
    val LightTextMuted = Color(0xFF6C727E)
    val LightActionPrimary = Color(0xFF111214)
    val LightInkOnAction = Color(0xFFFFFFFF)
    val LightSignalRed = Color(0xFFB8281C)
    val LightSignalRedSoft = Color(0xFFFBECEB)

    val DarkCanvas = Color(0xFF0B0C0E)
    val DarkCard = Color(0xFF15171A)
    val DarkSubtle = Color(0xFF1E2126)
    val DarkBorderSubtle = Color(0xFF262A31)
    val DarkBorderDashed = Color(0xFF353A44)
    val DarkTextPrimary = Color(0xFFF2F3F5)
    val DarkTextSecondary = Color(0xFF9BA1AD)
    val DarkTextMuted = Color(0xFF8A919E)
    val DarkActionPrimary = Color(0xFFF2F3F5)
    val DarkInkOnAction = Color(0xFF111214)
    val DarkSignalRed = Color(0xFFEE5345)
    val DarkSignalRedSoft = Color(0xFF2C1716)
}

data class BlockSwatchColors(
    val background: Color,
    val foreground: Color,
    val meta: Color,
    val border: Color,
)

fun blockSwatchColors(colorKey: String, dark: Boolean): BlockSwatchColors = when (colorKey) {
    "obsidian" -> if (dark) {
        BlockSwatchColors(Color(0xFFE6E8EC), Color(0xFF111214), Color(0xFF3C4049), Color(0xFFE6E8EC))
    } else {
        BlockSwatchColors(Color(0xFF18191C), Color(0xFFFFFFFF), Color(0xFFD4D7DE), Color(0xFF18191C))
    }
    "slate" -> if (dark) {
        BlockSwatchColors(Color(0xFF272C35), Color(0xFFF2F4F7), Color(0xFFB9C1CE), Color(0xFF3E4654))
    } else {
        BlockSwatchColors(Color(0xFF3B414C), Color(0xFFFFFFFF), Color(0xFFD6DBE3), Color(0xFF2F3540))
    }
    "stone" -> if (dark) {
        BlockSwatchColors(Color(0xFF252420), Color(0xFFF3F1EC), Color(0xFFB6B1A5), Color(0xFF3F3D36))
    } else {
        BlockSwatchColors(Color(0xFFECEAE4), Color(0xFF1D1C19), Color(0xFF56534B), Color(0xFFD3CFC5))
    }
    "steel" -> if (dark) {
        BlockSwatchColors(Color(0xFF1E242C), Color(0xFFEDF2F7), Color(0xFFA6B4C6), Color(0xFF364150))
    } else {
        BlockSwatchColors(Color(0xFFE4E9EF), Color(0xFF17202B), Color(0xFF445263), Color(0xFFC6D0DC))
    }
    "sage" -> if (dark) {
        BlockSwatchColors(Color(0xFF1D2621), Color(0xFFEEF4F0), Color(0xFFA5BAB0), Color(0xFF34443B))
    } else {
        BlockSwatchColors(Color(0xFFE5ECE7), Color(0xFF16231B), Color(0xFF425649), Color(0xFFC4D3C9))
    }
    "sand" -> if (dark) {
        BlockSwatchColors(Color(0xFF29241E), Color(0xFFF5F0E8), Color(0xFFBEB3A3), Color(0xFF453D33))
    } else {
        BlockSwatchColors(Color(0xFFEFEAE2), Color(0xFF241E16), Color(0xFF5B5144), Color(0xFFD8CFC1))
    }
    else -> if (dark) {
        BlockSwatchColors(KaizenPalette.DarkCard, KaizenPalette.DarkTextPrimary, KaizenPalette.DarkTextSecondary, KaizenPalette.DarkBorderSubtle)
    } else {
        BlockSwatchColors(KaizenPalette.LightCard, KaizenPalette.LightTextPrimary, KaizenPalette.LightTextSecondary, KaizenPalette.LightBorderSubtle)
    }
}
