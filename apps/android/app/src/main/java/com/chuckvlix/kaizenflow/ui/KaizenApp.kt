package com.chuckvlix.kaizenflow.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.CalendarToday
import androidx.compose.material.icons.rounded.Flag
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.automirrored.rounded.TrendingUp
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.chuckvlix.kaizenflow.data.SharedStrings
import com.chuckvlix.kaizenflow.ui.screens.GoalsScreen
import com.chuckvlix.kaizenflow.ui.screens.KaizenScreen
import com.chuckvlix.kaizenflow.ui.screens.LoginScreen
import com.chuckvlix.kaizenflow.ui.screens.ModesScreen
import com.chuckvlix.kaizenflow.ui.screens.SettingsScreen
import com.chuckvlix.kaizenflow.ui.screens.TodayScreen
import com.chuckvlix.kaizenflow.ui.theme.KaizenTheme

@Composable
fun KaizenApp(
    viewModel: KaizenViewModel,
    strings: SharedStrings,
) {
    val state by viewModel.state.collectAsState()
    val snackbarHostState = remember { SnackbarHostState() }

    LaunchedEffect(state.message) {
        val msg = state.message ?: return@LaunchedEffect
        snackbarHostState.showSnackbar(msg)
        viewModel.clearMessage()
    }

    KaizenTheme(themeChoice = state.themeChoice) {
        val configError = state.configError
        if (configError != null) {
            MissingConfigScreen(error = configError)
            return@KaizenTheme
        }

        if (state.booting) {
            Surface(
                modifier = Modifier.fillMaxSize(),
                color = MaterialTheme.colorScheme.background,
            ) {
                Box(contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = MaterialTheme.colorScheme.primary)
                }
            }
            return@KaizenTheme
        }

        if (!state.signedIn) {
            LoginScreen(
                locale = state.locale,
                themeChoice = state.themeChoice,
                busy = state.authBusy,
                errorText = state.authError,
                strings = strings,
                onSubmit = viewModel::signIn,
                onChangeLocale = viewModel::setLocale,
                onChangeTheme = viewModel::setThemeChoice,
            )
            return@KaizenTheme
        }

        Scaffold(
            containerColor = MaterialTheme.colorScheme.background,
            snackbarHost = { SnackbarHost(snackbarHostState) },
            bottomBar = {
                NavigationBar(containerColor = MaterialTheme.colorScheme.surface) {
                    val items = listOf(
                        Triple(AppTab.TODAY, "nav.today", Icons.Rounded.CalendarToday),
                        Triple(AppTab.GOALS, "nav.goals", Icons.Rounded.Flag),
                        Triple(AppTab.KAIZEN, "nav.kaizen", Icons.AutoMirrored.Rounded.TrendingUp),
                        Triple(AppTab.MODES, "nav.modes", Icons.Rounded.Tune),
                        Triple(AppTab.SETTINGS, "nav.settings", Icons.Rounded.Settings),
                    )
                    items.forEach { (tab, labelKey, icon) ->
                        val label = strings.get(state.locale, labelKey)
                        NavigationBarItem(
                            selected = state.activeTab == tab,
                            onClick = { viewModel.selectTab(tab) },
                            icon = { Icon(imageVector = icon, contentDescription = label) },
                            label = { Text(text = label, maxLines = 1) },
                        )
                    }
                }
            },
        ) { innerPadding ->
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(innerPadding),
            ) {
                when (state.activeTab) {
                    AppTab.TODAY -> TodayScreen(state = state, strings = strings, vm = viewModel)
                    AppTab.GOALS -> GoalsScreen(state = state, strings = strings, vm = viewModel)
                    AppTab.KAIZEN -> KaizenScreen(state = state, strings = strings, vm = viewModel)
                    AppTab.MODES -> ModesScreen(state = state, strings = strings, vm = viewModel)
                    AppTab.SETTINGS -> SettingsScreen(state = state, strings = strings, vm = viewModel)
                }
            }
        }
    }
}

@Composable
private fun MissingConfigScreen(error: String) {
    Surface(
        modifier = Modifier.fillMaxSize(),
        color = MaterialTheme.colorScheme.background,
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(24.dp),
            contentAlignment = Alignment.Center,
        ) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
            ) {
                Column(
                    modifier = Modifier.padding(24.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Text(
                        text = "Kaizen Flow",
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(
                        text = "Configuration Required",
                        style = MaterialTheme.typography.headlineSmall,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = MaterialTheme.colorScheme.errorContainer,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.4f)),
                    ) {
                        Text(
                            text = error,
                            modifier = Modifier.padding(12.dp),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                        )
                    }
                }
            }
        }
    }
}
