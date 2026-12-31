package com.chuckvlix.kaizenflow.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Archive
import androidx.compose.material.icons.rounded.ArrowDownward
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.RadioButtonUnchecked
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.chuckvlix.kaizenflow.core.GoalAreaFfi
import com.chuckvlix.kaizenflow.core.GoalReq
import com.chuckvlix.kaizenflow.core.GoalWithProgressFfi
import com.chuckvlix.kaizenflow.data.Formatters
import com.chuckvlix.kaizenflow.data.SharedStrings
import com.chuckvlix.kaizenflow.ui.AppUiState
import com.chuckvlix.kaizenflow.ui.KaizenViewModel

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun GoalsScreen(
    state: AppUiState,
    strings: SharedStrings,
    vm: KaizenViewModel,
) {
    val locale = state.locale
    val view = state.goalsView

    var newAreaName by remember { mutableStateOf("") }
    var editingArea by remember { mutableStateOf<GoalAreaFfi?>(null) }
    var showGoalDialog by remember { mutableStateOf(false) }
    var editingGoal by remember { mutableStateOf<GoalWithProgressFfi?>(null) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = strings.get(locale, "goals.title"),
                style = MaterialTheme.typography.headlineSmall,
            )
            IconButton(onClick = {
                editingGoal = null
                showGoalDialog = true
            }) {
                Icon(Icons.Rounded.Add, contentDescription = strings.get(locale, "goals.addBtn"))
            }
        }

        if (view == null) {
            SectionCard {
                Text(
                    text = strings.get(locale, "common.none"),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            return@Column
        }

        SectionCard {
            Text(
                text = strings.get(locale, "areas.title"),
                style = MaterialTheme.typography.titleMedium,
            )
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                view.areas.forEach { area ->
                    FilterChip(
                        selected = false,
                        onClick = { editingArea = area },
                        label = { Text("${area.name} (${area.goalCount})") },
                    )
                }
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedTextField(
                    value = newAreaName,
                    onValueChange = { newAreaName = it },
                    placeholder = { Text(strings.get(locale, "areas.newPlaceholder")) },
                    singleLine = true,
                    modifier = Modifier.weight(1f),
                )
                Button(
                    enabled = newAreaName.isNotBlank(),
                    onClick = {
                        vm.createGoalArea(newAreaName.trim()) { newAreaName = "" }
                    },
                ) {
                    Text(strings.get(locale, "areas.addBtn"))
                }
            }
        }

        if (view.activeGoals.isEmpty()) {
            SectionCard {
                Text(
                    text = strings.get(locale, "goals.emptyTitle"),
                    style = MaterialTheme.typography.titleMedium,
                )
            }
        } else {
            view.activeGoals.forEachIndexed { idx, item ->
                val g = item.goal
                SectionCard {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(g.title, style = MaterialTheme.typography.titleMedium)
                            Text(
                                text = "${g.area} · ${
                                    if (g.targetUnit == "minutes") {
                                        "${Formatters.formatMinutesCompact(item.weeklyEarned)} / ${Formatters.formatMinutesCompact(g.weeklyTarget)}"
                                    } else {
                                        "${item.weeklyEarned} / ${g.weeklyTarget}"
                                    }
                                }",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        PillBadge(text = Formatters.formatPercent(item.weeklyRatio))
                    }
                    LinearProgressIndicator(
                        progress = { item.weeklyRatio.toFloat().coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(
                        text = "${Formatters.formatMinutesCompact(item.lifetimeMinutes)} · ${item.lifetimeSessions} sessions",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.End,
                    ) {
                        IconButton(
                            enabled = idx > 0,
                            onClick = { vm.reorderGoals(g.id, view.activeGoals[idx - 1].goal.id) },
                        ) {
                            Icon(Icons.Rounded.ArrowUpward, contentDescription = "Move goal up")
                        }
                        IconButton(
                            enabled = idx < view.activeGoals.lastIndex,
                            onClick = { vm.reorderGoals(g.id, view.activeGoals[idx + 1].goal.id) },
                        ) {
                            Icon(Icons.Rounded.ArrowDownward, contentDescription = "Move goal down")
                        }
                        IconButton(onClick = { vm.setGoalCompleted(g.id, true) }) {
                            Icon(Icons.Rounded.RadioButtonUnchecked, contentDescription = "Complete goal")
                        }
                        IconButton(onClick = {
                            editingGoal = item
                            showGoalDialog = true
                        }) {
                            Icon(Icons.Rounded.Edit, contentDescription = "Edit goal")
                        }
                        IconButton(onClick = { vm.archiveGoal(g.id) }) {
                            Icon(Icons.Rounded.Archive, contentDescription = "Archive goal")
                        }
                    }
                }
            }
        }

        if (view.completedGoals.isNotEmpty()) {
            Text(
                text = strings.get(locale, "goals.completedHeading"),
                style = MaterialTheme.typography.titleLarge,
            )
            view.completedGoals.forEach { item ->
                val g = item.goal
                SectionCard {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(g.title, style = MaterialTheme.typography.titleMedium)
                            Text(
                                text = "${g.area} · ${Formatters.formatMinutesCompact(item.lifetimeMinutes)}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        IconButton(onClick = { vm.setGoalCompleted(g.id, false) }) {
                            Icon(Icons.Rounded.CheckCircle, contentDescription = "Reopen goal")
                        }
                    }
                }
            }
        }
    }

    editingArea?.let { area ->
        var name by remember(area.id) { mutableStateOf(area.name) }
        AlertDialog(
            onDismissRequest = { editingArea = null },
            title = { Text(area.name) },
            text = {
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                Button(
                    enabled = name.isNotBlank(),
                    onClick = { vm.updateGoalArea(area.id, name.trim()) { editingArea = null } },
                ) {
                    Text(strings.get(locale, "common.save"))
                }
            },
            dismissButton = {
                Row {
                    if (area.goalCount == 0u && area.templateCount == 0u) {
                        TextButton(onClick = { vm.deleteGoalArea(area.id) { editingArea = null } }) {
                            Icon(Icons.Rounded.Delete, contentDescription = null)
                            Text("Delete")
                        }
                    }
                    TextButton(onClick = { editingArea = null }) {
                        Text(strings.get(locale, "common.cancel"))
                    }
                }
            },
        )
    }

    if (showGoalDialog && view != null) {
        val existing = editingGoal?.goal
        var title by remember(existing?.id) { mutableStateOf(existing?.title.orEmpty()) }
        var areaId by remember(existing?.id) {
            mutableStateOf(existing?.areaId ?: view.areas.firstOrNull()?.id.orEmpty())
        }
        var targetUnit by remember(existing?.id) { mutableStateOf(existing?.targetUnit ?: "minutes") }
        var weeklyTarget by remember(existing?.id) {
            mutableStateOf((existing?.weeklyTarget ?: 180).toString())
        }
        var targetDate by remember(existing?.id) { mutableStateOf(existing?.targetDate.orEmpty()) }
        var confirmDelete by remember(existing?.id) { mutableStateOf(false) }

        AlertDialog(
            onDismissRequest = { showGoalDialog = false },
            title = {
                Text(
                    if (existing == null) strings.get(locale, "goals.addBtn") else existing.title,
                )
            },
            text = {
                Column(
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    OutlinedTextField(
                        value = title,
                        onValueChange = { title = it },
                        label = { Text("Title") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        view.areas.forEach { a ->
                            FilterChip(
                                selected = areaId == a.id,
                                onClick = { areaId = a.id },
                                label = { Text(a.name) },
                            )
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        FilterChip(
                            selected = targetUnit == "minutes",
                            onClick = { targetUnit = "minutes" },
                            label = { Text("Minutes") },
                        )
                        FilterChip(
                            selected = targetUnit == "sessions",
                            onClick = { targetUnit = "sessions" },
                            label = { Text("Sessions") },
                        )
                    }
                    OutlinedTextField(
                        value = weeklyTarget,
                        onValueChange = { weeklyTarget = it.filter(Char::isDigit) },
                        label = { Text("Weekly target") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = targetDate,
                        onValueChange = { targetDate = it },
                        label = { Text("Target date (YYYY-MM-DD)") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    if (existing != null && confirmDelete) {
                        Text(
                            text = strings.get(locale, "common.deleteItem", mapOf("title" to existing.title)),
                            color = MaterialTheme.colorScheme.error,
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
            },
            confirmButton = {
                if (existing != null && confirmDelete) {
                    Button(onClick = {
                        vm.deleteGoal(existing.id) { showGoalDialog = false }
                    }) {
                        Text("Confirm Delete")
                    }
                } else {
                    Button(
                        enabled = title.isNotBlank() && areaId.isNotBlank() && (weeklyTarget.toIntOrNull() ?: 0) > 0,
                        onClick = {
                            val req = GoalReq(
                                title = title.trim(),
                                areaId = areaId,
                                targetUnit = targetUnit,
                                weeklyTarget = weeklyTarget.toIntOrNull() ?: 1,
                                targetDate = targetDate.trim().takeIf { it.isNotBlank() },
                            )
                            if (existing == null) {
                                vm.createGoal(req) { showGoalDialog = false }
                            } else {
                                vm.updateGoal(existing.id, req) { showGoalDialog = false }
                            }
                        },
                    ) {
                        Text(strings.get(locale, "common.save"))
                    }
                }
            },
            dismissButton = {
                Row {
                    if (existing != null && !confirmDelete) {
                        TextButton(onClick = { confirmDelete = true }) {
                            Text("Delete", color = MaterialTheme.colorScheme.error)
                        }
                    }
                    TextButton(onClick = { showGoalDialog = false }) {
                        Text(strings.get(locale, "common.cancel"))
                    }
                }
            },
        )
    }
}
