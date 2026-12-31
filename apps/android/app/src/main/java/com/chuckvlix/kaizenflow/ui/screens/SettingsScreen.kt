package com.chuckvlix.kaizenflow.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.chuckvlix.kaizenflow.core.SyncStatusFfi
import com.chuckvlix.kaizenflow.data.AppLocale
import com.chuckvlix.kaizenflow.data.Formatters
import com.chuckvlix.kaizenflow.data.SharedStrings
import com.chuckvlix.kaizenflow.data.ThemeChoice
import com.chuckvlix.kaizenflow.ui.AppUiState
import com.chuckvlix.kaizenflow.ui.KaizenViewModel

@Composable
fun SettingsScreen(
    state: AppUiState,
    strings: SharedStrings,
    vm: KaizenViewModel,
) {
    val locale = state.locale
    val sync = state.syncState
    val statusText = when (sync.status) {
        SyncStatusFfi.SYNCING -> strings.get(locale, "account.syncing")
        SyncStatusFfi.OFFLINE -> strings.get(locale, "account.badgeOffline")
        SyncStatusFfi.SYNCED -> strings.get(locale, "account.badgeSupabase")
        SyncStatusFfi.PENDING -> if (sync.pendingCount > 0u) "${sync.pendingCount} pending" else "Pending"
        SyncStatusFfi.ERROR -> strings.get(locale, "common.syncError")
        SyncStatusFfi.IDLE -> "Idle"
    }
    val formattedLast = Formatters.formatLastSynced(sync.lastSyncedAt, locale)

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Text(
            text = strings.get(locale, "settings.title"),
            style = MaterialTheme.typography.headlineSmall,
            color = MaterialTheme.colorScheme.onBackground,
        )

        SectionCard {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = strings.get(locale, "account.cloudSync"),
                    style = MaterialTheme.typography.titleMedium,
                )
                PillBadge(
                    text = statusText,
                    containerColor = when (sync.status) {
                        SyncStatusFfi.ERROR -> MaterialTheme.colorScheme.errorContainer
                        SyncStatusFfi.SYNCED -> MaterialTheme.colorScheme.primary
                        else -> MaterialTheme.colorScheme.surfaceVariant
                    },
                    contentColor = when (sync.status) {
                        SyncStatusFfi.ERROR -> MaterialTheme.colorScheme.onErrorContainer
                        SyncStatusFfi.SYNCED -> MaterialTheme.colorScheme.onPrimary
                        else -> MaterialTheme.colorScheme.onSurfaceVariant
                    },
                )
            }
            state.email?.let {
                Text(
                    text = it,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                )
            }
            if (formattedLast.isNotBlank()) {
                Text(
                    text = "${strings.get(locale, "account.badgeSupabase")} · $formattedLast",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (!sync.lastError.isNullOrBlank()) {
                Text(
                    text = sync.lastError,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Button(
                    onClick = vm::syncNow,
                    enabled = !state.syncBusy,
                    modifier = Modifier.weight(1f).height(48.dp),
                    shape = RoundedCornerShape(10.dp),
                ) {
                    Icon(Icons.Rounded.Sync, contentDescription = null)
                    Text(
                        text = strings.get(
                            locale,
                            if (state.syncBusy || sync.status == SyncStatusFfi.SYNCING) {
                                "account.syncing"
                            } else {
                                "account.syncNow"
                            },
                        ),
                        modifier = Modifier.padding(start = 6.dp),
                    )
                }
                OutlinedButton(
                    onClick = vm::signOut,
                    enabled = !state.syncBusy,
                    modifier = Modifier.weight(1f).height(48.dp),
                    shape = RoundedCornerShape(10.dp),
                    colors = ButtonDefaults.outlinedButtonColors(
                        contentColor = MaterialTheme.colorScheme.error,
                    ),
                ) {
                    Icon(Icons.AutoMirrored.Rounded.Logout, contentDescription = null)
                    Text(
                        text = strings.get(locale, "account.signOut"),
                        modifier = Modifier.padding(start = 6.dp),
                    )
                }
            }
        }

        SectionCard {
            Text(
                text = strings.get(locale, "theme.cardTitle"),
                style = MaterialTheme.typography.titleMedium,
            )
            Text(
                text = strings.get(locale, "theme.cardDesc"),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf(
                    ThemeChoice.SYSTEM to "theme.system",
                    ThemeChoice.LIGHT to "theme.light",
                    ThemeChoice.DARK to "theme.dark",
                ).forEach { (choice, key) ->
                    FilterChip(
                        selected = state.themeChoice == choice,
                        onClick = { vm.setThemeChoice(choice) },
                        label = { Text(strings.get(locale, key)) },
                    )
                }
            }
        }

        SectionCard {
            Text(
                text = strings.get(locale, "lang.cardTitle"),
                style = MaterialTheme.typography.titleMedium,
            )
            Text(
                text = strings.get(locale, "lang.cardDesc"),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(
                    selected = state.locale == AppLocale.EN,
                    onClick = { vm.setLocale(AppLocale.EN) },
                    label = { Text(strings.get(locale, "lang.english")) },
                )
                FilterChip(
                    selected = state.locale == AppLocale.ES,
                    onClick = { vm.setLocale(AppLocale.ES) },
                    label = { Text(strings.get(locale, "lang.spanish")) },
                )
            }
        }
    }
}
