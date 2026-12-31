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
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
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
import com.chuckvlix.kaizenflow.core.AddModeBlockReq
import com.chuckvlix.kaizenflow.core.BlockTemplateFfi
import com.chuckvlix.kaizenflow.core.BlockTemplateReq
import com.chuckvlix.kaizenflow.core.DayModeFfi
import com.chuckvlix.kaizenflow.core.DayModeReq
import com.chuckvlix.kaizenflow.core.HabitReq
import com.chuckvlix.kaizenflow.data.Formatters
import com.chuckvlix.kaizenflow.data.SharedStrings
import com.chuckvlix.kaizenflow.ui.AppUiState
import com.chuckvlix.kaizenflow.ui.KaizenViewModel

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ModesScreen(
    state: AppUiState,
    strings: SharedStrings,
    vm: KaizenViewModel,
) {
    val locale = state.locale
    val view = state.modesView

    var showModeDialog by remember { mutableStateOf(false) }
    var editingMode by remember { mutableStateOf<DayModeFfi?>(null) }
    var selectedModeForSlots by remember { mutableStateOf<DayModeFfi?>(null) }
    var editingTemplate by remember { mutableStateOf<BlockTemplateFfi?>(null) }
    var showTemplateDialog by remember { mutableStateOf(false) }
    var newHabitTitle by remember { mutableStateOf("") }
    var newHabitDays by remember { mutableStateOf("5") }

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
                text = strings.get(locale, "modes.title"),
                style = MaterialTheme.typography.headlineSmall,
            )
            IconButton(onClick = {
                editingMode = null
                showModeDialog = true
            }) {
                Icon(Icons.Rounded.Add, contentDescription = strings.get(locale, "modes.addBtn"))
            }
        }

        if (view == null) {
            SectionCard {
                Text(strings.get(locale, "common.none"), style = MaterialTheme.typography.bodyMedium)
            }
            return@Column
        }

        view.modes.forEach { mode ->
            SectionCard {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(mode.name, style = MaterialTheme.typography.titleMedium)
                        Text(
                            text = "${Formatters.formatMinute(mode.shutdownMinute)} · ${
                                Formatters.formatWeekdays(mode.weekdays, strings, locale)
                            }",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Row {
                        TextButton(onClick = { selectedModeForSlots = mode }) {
                            Text("${mode.blocks.size} blocks")
                        }
                        IconButton(onClick = {
                            editingMode = mode
                            showModeDialog = true
                        }) {
                            Icon(Icons.Rounded.Edit, contentDescription = "Edit mode")
                        }
                    }
                }
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = strings.get(locale, "templates.title"),
                style = MaterialTheme.typography.titleLarge,
            )
            IconButton(onClick = {
                editingTemplate = null
                showTemplateDialog = true
            }) {
                Icon(Icons.Rounded.Add, contentDescription = strings.get(locale, "templates.addBtn"))
            }
        }

        if (view.templates.isEmpty()) {
            SectionCard {
                Text(
                    text = strings.get(locale, "templates.empty"),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        } else {
            view.templates.forEach { tpl ->
                SectionCard {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(tpl.title, style = MaterialTheme.typography.titleMedium)
                            Text(
                                text = "${tpl.areaName} · ${if (tpl.isRest) "Rest" else "Productive"} · ${tpl.usedSlotCount} slots",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        Row {
                            IconButton(onClick = {
                                editingTemplate = tpl
                                showTemplateDialog = true
                            }) {
                                Icon(
                                    Icons.Rounded.Edit,
                                    contentDescription = strings.get(locale, "templates.editAria", mapOf("title" to tpl.title)),
                                )
                            }
                            if (tpl.usedSlotCount == 0u) {
                                IconButton(onClick = { vm.deleteBlockTemplate(tpl.id) }) {
                                    Icon(
                                        Icons.Rounded.Delete,
                                        contentDescription = strings.get(locale, "templates.deleteAria", mapOf("title" to tpl.title)),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        Text(
            text = strings.get(locale, "today.dailyHabits"),
            style = MaterialTheme.typography.titleLarge,
        )
        SectionCard {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedTextField(
                    value = newHabitTitle,
                    onValueChange = { newHabitTitle = it },
                    placeholder = { Text("New habit") },
                    singleLine = true,
                    modifier = Modifier.weight(1f),
                )
                OutlinedTextField(
                    value = newHabitDays,
                    onValueChange = { newHabitDays = it.filter(Char::isDigit).take(1) },
                    label = { Text("d/wk") },
                    singleLine = true,
                    modifier = Modifier.weight(0.35f),
                )
                Button(
                    enabled = newHabitTitle.isNotBlank(),
                    onClick = {
                        val days = (newHabitDays.toIntOrNull() ?: 5).coerceIn(1, 7)
                        vm.createHabit(HabitReq(newHabitTitle.trim(), days)) {
                            newHabitTitle = ""
                            newHabitDays = "5"
                        }
                    },
                ) {
                    Text("+")
                }
            }

            view.habits.forEachIndexed { idx, habit ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(habit.title, style = MaterialTheme.typography.bodyMedium)
                        Text(
                            text = "${habit.weeklyTargetDays} d/wk",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Row {
                        IconButton(
                            enabled = idx > 0,
                            onClick = { vm.reorderHabits(habit.id, view.habits[idx - 1].id) },
                        ) {
                            Icon(Icons.Rounded.ArrowUpward, contentDescription = "Move habit up")
                        }
                        IconButton(
                            enabled = idx < view.habits.lastIndex,
                            onClick = { vm.reorderHabits(habit.id, view.habits[idx + 1].id) },
                        ) {
                            Icon(Icons.Rounded.ArrowDownward, contentDescription = "Move habit down")
                        }
                        IconButton(onClick = { vm.archiveHabit(habit.id) }) {
                            Icon(Icons.Rounded.Archive, contentDescription = "Archive habit")
                        }
                    }
                }
            }
        }
    }

    if (showModeDialog && view != null) {
        val existing = editingMode
        var name by remember(existing?.id) { mutableStateOf(existing?.name.orEmpty()) }
        var shutdown by remember(existing?.id) {
            mutableStateOf(Formatters.formatMinute(existing?.shutdownMinute ?: 1140))
        }
        var weekdays by remember(existing?.id) {
            mutableStateOf(existing?.weekdays?.map { it.toInt() }?.toSet() ?: emptySet())
        }
        val labels = Formatters.weekdayLabels(strings, locale)

        AlertDialog(
            onDismissRequest = { showModeDialog = false },
            title = { Text(existing?.name ?: strings.get(locale, "modes.addBtn")) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = name,
                        onValueChange = { name = it },
                        label = { Text("Mode name") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = shutdown,
                        onValueChange = { shutdown = it },
                        label = { Text("Shutdown (HH:MM)") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        labels.forEachIndexed { day, label ->
                            FilterChip(
                                selected = weekdays.contains(day),
                                onClick = {
                                    weekdays = if (weekdays.contains(day)) weekdays - day else weekdays + day
                                },
                                label = { Text(label) },
                            )
                        }
                    }
                }
            },
            confirmButton = {
                Button(
                    enabled = name.isNotBlank(),
                    onClick = {
                        val shutMin = Formatters.parseTimeInput(shutdown) ?: return@Button
                        val req = DayModeReq(
                            name = name.trim(),
                            shutdownMinute = shutMin,
                            weekdays = weekdays.sorted().map { it.toByte() }.toByteArray(),
                        )
                        if (existing == null) {
                            vm.createDayMode(req) { showModeDialog = false }
                        } else {
                            vm.updateDayMode(existing.id, req) { showModeDialog = false }
                        }
                    },
                ) {
                    Text(strings.get(locale, "common.save"))
                }
            },
            dismissButton = {
                Row {
                    if (existing != null && view.modes.size > 1) {
                        TextButton(onClick = { vm.deleteDayMode(existing.id) { showModeDialog = false } }) {
                            Text("Delete", color = MaterialTheme.colorScheme.error)
                        }
                    }
                    TextButton(onClick = { showModeDialog = false }) {
                        Text(strings.get(locale, "common.cancel"))
                    }
                }
            },
        )
    }

    selectedModeForSlots?.let { mode ->
        val liveMode = view?.modes?.find { it.id == mode.id } ?: mode
        var tplId by remember(liveMode.id) {
            mutableStateOf(view?.templates?.firstOrNull()?.id.orEmpty())
        }
        var start by remember(liveMode.id) { mutableStateOf("09:00") }
        var end by remember(liveMode.id) { mutableStateOf("10:00") }

        AlertDialog(
            onDismissRequest = { selectedModeForSlots = null },
            title = { Text(liveMode.name) },
            text = {
                Column(
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    liveMode.blocks.forEach { mb ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(mb.title, style = MaterialTheme.typography.bodyMedium)
                                Text(
                                    text = "${Formatters.formatMinute(mb.startMinute)}–${Formatters.formatMinute(mb.endMinute)}",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            IconButton(onClick = { vm.deleteModeBlock(mb.id) }) {
                                Icon(Icons.Rounded.Delete, contentDescription = "Remove slot")
                            }
                        }
                    }
                    if (!view?.templates.isNullOrEmpty()) {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            view.templates.forEach { tpl ->
                                FilterChip(
                                    selected = tplId == tpl.id,
                                    onClick = { tplId = tpl.id },
                                    label = { Text(tpl.title) },
                                )
                            }
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedTextField(
                                value = start,
                                onValueChange = { start = it },
                                label = { Text("Start") },
                                singleLine = true,
                                modifier = Modifier.weight(1f),
                            )
                            OutlinedTextField(
                                value = end,
                                onValueChange = { end = it },
                                label = { Text("End") },
                                singleLine = true,
                                modifier = Modifier.weight(1f),
                            )
                        }
                        Button(
                            onClick = {
                                val s = Formatters.parseTimeInput(start) ?: return@Button
                                val e = Formatters.parseTimeInput(end) ?: return@Button
                                val tpl = view.templates.find { it.id == tplId } ?: return@Button
                                vm.addModeBlock(
                                    AddModeBlockReq(
                                        modeId = liveMode.id,
                                        templateId = tpl.id,
                                        title = tpl.title,
                                        category = "custom",
                                        color = tpl.color,
                                        startMinute = s,
                                        endMinute = e,
                                        goalId = tpl.goalId,
                                    ),
                                )
                            },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text("Add Slot")
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { selectedModeForSlots = null }) {
                    Text(strings.get(locale, "common.save"))
                }
            },
        )
    }

    if (showTemplateDialog && view != null) {
        val existing = editingTemplate
        var title by remember(existing?.id) { mutableStateOf(existing?.title.orEmpty()) }
        var areaId by remember(existing?.id) {
            mutableStateOf(existing?.areaId ?: view.areas.firstOrNull()?.id.orEmpty())
        }
        var isRest by remember(existing?.id) { mutableStateOf(existing?.isRest ?: false) }
        var color by remember(existing?.id) { mutableStateOf(existing?.color ?: "obsidian") }

        AlertDialog(
            onDismissRequest = { showTemplateDialog = false },
            title = {
                Text(
                    if (existing == null) strings.get(locale, "templates.addHeading") else strings.get(locale, "templates.editTitle"),
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = title,
                        onValueChange = { title = it },
                        label = { Text(strings.get(locale, "templates.titlePlaceholder")) },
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
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(strings.get(locale, "templates.typeRest"))
                        Switch(checked = isRest, onCheckedChange = { isRest = it })
                    }
                    ColorSwatchPicker(
                        selectedColor = color,
                        strings = strings,
                        locale = locale,
                        onSelect = { color = it },
                    )
                }
            },
            confirmButton = {
                Button(
                    enabled = title.isNotBlank() && areaId.isNotBlank(),
                    onClick = {
                        val req = BlockTemplateReq(
                            title = title.trim(),
                            areaId = areaId,
                            isRest = isRest,
                            goalId = existing?.goalId,
                            color = color,
                        )
                        if (existing == null) {
                            vm.createBlockTemplate(req) { showTemplateDialog = false }
                        } else {
                            vm.updateBlockTemplate(existing.id, req) { showTemplateDialog = false }
                        }
                    },
                ) {
                    Text(strings.get(locale, "common.save"))
                }
            },
            dismissButton = {
                TextButton(onClick = { showTemplateDialog = false }) {
                    Text(strings.get(locale, "common.cancel"))
                }
            },
        )
    }
}
