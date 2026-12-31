package com.chuckvlix.kaizenflow.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.ChevronLeft
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.RadioButtonUnchecked
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import com.chuckvlix.kaizenflow.core.AddAdHocBlockReq
import com.chuckvlix.kaizenflow.core.DayBlockFfi
import com.chuckvlix.kaizenflow.core.MoveBlockReq
import com.chuckvlix.kaizenflow.core.RescheduleBlockReq
import com.chuckvlix.kaizenflow.core.UpdateBlockStatusReq
import com.chuckvlix.kaizenflow.data.Formatters
import com.chuckvlix.kaizenflow.data.SharedStrings
import com.chuckvlix.kaizenflow.ui.AppUiState
import com.chuckvlix.kaizenflow.ui.KaizenViewModel
import com.chuckvlix.kaizenflow.ui.theme.LocalIsDarkTheme
import com.chuckvlix.kaizenflow.ui.theme.blockSwatchColors

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TodayScreen(
    state: AppUiState,
    strings: SharedStrings,
    vm: KaizenViewModel,
) {
    val locale = state.locale
    val view = state.todayView
    val isDark = LocalIsDarkTheme.current

    var selectedBlock by remember { mutableStateOf<DayBlockFfi?>(null) }
    var showAddDialog by remember { mutableStateOf(false) }
    var showShutdownDialog by remember { mutableStateOf(false) }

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
            Column {
                Text(
                    text = strings.get(locale, "today.title"),
                    style = MaterialTheme.typography.headlineSmall,
                )
                view?.let {
                    Text(
                        text = Formatters.formatDateHeading(it.dateKey, locale),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = { vm.shiftDay(-1L) }) {
                    Icon(Icons.Rounded.ChevronLeft, contentDescription = strings.get(locale, "today.prevDayAria"))
                }
                TextButton(onClick = vm::resetDay) {
                    Text(strings.get(locale, "common.today"))
                }
                IconButton(onClick = { vm.shiftDay(1L) }) {
                    Icon(Icons.Rounded.ChevronRight, contentDescription = strings.get(locale, "today.nextDayAria"))
                }
                IconButton(onClick = { showAddDialog = true }) {
                    Icon(Icons.Rounded.Add, contentDescription = strings.get(locale, "today.addBlockAria"))
                }
            }
        }

        if (view == null) {
            SectionCard {
                Text(
                    text = strings.get(locale, "today.loadErrorMsg"),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            return@Column
        }

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            PillBadge(
                text = strings.get(
                    locale,
                    "today.nowTelemetry",
                    mapOf("time" to Formatters.formatMinute(view.currentMinute)),
                ),
            )
            PillBadge(
                text = strings.get(
                    locale,
                    "today.shutdownTelemetry",
                    mapOf("time" to Formatters.formatMinute(view.instance.shutdownMinute)),
                ),
                containerColor = if (view.isShutdownActive) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.surfaceVariant,
                contentColor = if (view.isShutdownActive) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }

        if (view.modes.isNotEmpty()) {
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                view.modes.forEach { mode ->
                    FilterChip(
                        selected = view.instance.modeId == mode.id,
                        onClick = { vm.switchDayMode(view.dateKey, mode.id) },
                        label = { Text(mode.name) },
                    )
                }
            }
        }

        if (view.isShutdownClosed) {
            SectionCard {
                Text(
                    text = strings.get(locale, "today.closedBanner"),
                    style = MaterialTheme.typography.titleMedium,
                )
            }
        } else if (view.isShutdownActive) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(14.dp),
                color = MaterialTheme.colorScheme.errorContainer,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.45f)),
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = strings.get(
                            locale,
                            "today.shutdownTitle",
                            mapOf("time" to Formatters.formatMinute(view.instance.shutdownMinute)),
                        ),
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                    )
                    Text(
                        text = if (view.pendingProductiveBlocks.isEmpty()) {
                            strings.get(locale, "today.shutdownAllDone")
                        } else if (view.pendingProductiveBlocks.size == 1) {
                            strings.get(locale, "today.shutdownPendingOne", mapOf("count" to 1))
                        } else {
                            strings.get(
                                locale,
                                "today.shutdownPendingMany",
                                mapOf("count" to view.pendingProductiveBlocks.size),
                            )
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                    )
                    Button(
                        onClick = { showShutdownDialog = true },
                        shape = RoundedCornerShape(10.dp),
                    ) {
                        Text(strings.get(locale, "today.reviewCloseDay"))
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
                text = strings.get(locale, "today.scheduleTitle"),
                style = MaterialTheme.typography.titleLarge,
            )
            PillBadge(
                text = if (view.blocks.size == 1) {
                    strings.get(locale, "today.blockCountOne", mapOf("count" to 1))
                } else {
                    strings.get(locale, "today.blockCountMany", mapOf("count" to view.blocks.size))
                },
            )
        }

        if (view.blocks.isEmpty()) {
            SectionCard {
                Text(
                    text = strings.get(locale, "today.emptyBlocksTitle"),
                    style = MaterialTheme.typography.titleMedium,
                )
                Text(
                    text = strings.get(locale, "today.emptyBlocksMsg"),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                view.blocks.forEach { block ->
                    val swatch = blockSwatchColors(block.color, isDark)
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { selectedBlock = block },
                        shape = RoundedCornerShape(12.dp),
                        color = swatch.background,
                        border = BorderStroke(1.dp, swatch.border),
                    ) {
                        Column(
                            modifier = Modifier.padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = "${Formatters.formatMinute(block.startMinute)}–${Formatters.formatMinute(block.endMinute)}",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = swatch.meta,
                                )
                                PillBadge(
                                    text = block.status.uppercase(),
                                    containerColor = swatch.background,
                                    contentColor = swatch.foreground,
                                    borderColor = swatch.meta.copy(alpha = 0.5f),
                                )
                            }
                            Text(
                                text = block.title,
                                style = MaterialTheme.typography.titleMedium,
                                color = swatch.foreground,
                                textDecoration = if (block.status == "skipped" || block.status == "moved") {
                                    TextDecoration.LineThrough
                                } else {
                                    TextDecoration.None
                                },
                            )
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Text(
                                    text = block.areaName,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = swatch.meta,
                                )
                                block.goalTitle?.let {
                                    Text(
                                        text = "· $it",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = swatch.meta,
                                    )
                                }
                                if (block.isOvertime) {
                                    PillBadge(
                                        text = strings.get(locale, "today.overtimeBadge"),
                                        containerColor = MaterialTheme.colorScheme.errorContainer,
                                        contentColor = MaterialTheme.colorScheme.onErrorContainer,
                                        borderColor = MaterialTheme.colorScheme.error.copy(alpha = 0.4f),
                                    )
                                }
                                block.frictionTag?.let { tag ->
                                    PillBadge(
                                        text = strings.get(
                                            locale,
                                            "today.frictionBadge",
                                            mapOf("label" to Formatters.frictionLabel(tag, strings, locale)),
                                        ),
                                        containerColor = swatch.background,
                                        contentColor = swatch.meta,
                                        borderColor = swatch.meta.copy(alpha = 0.4f),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        SectionCard {
            Text(
                text = strings.get(locale, "today.weeklyPulse"),
                style = MaterialTheme.typography.titleMedium,
            )
            Text(
                text = "${strings.get(locale, "kaizen.goalAdherence")}: ${Formatters.formatPercent(view.overallGoalRatio)}",
                style = MaterialTheme.typography.bodySmall,
            )
            LinearProgressIndicator(
                progress = { view.overallGoalRatio.toFloat().coerceIn(0f, 1f) },
                modifier = Modifier.fillMaxWidth(),
            )
            Text(
                text = "${strings.get(locale, "kaizen.habitConsistency")}: ${Formatters.formatPercent(view.overallHabitRatio)}",
                style = MaterialTheme.typography.bodySmall,
            )
            LinearProgressIndicator(
                progress = { view.overallHabitRatio.toFloat().coerceIn(0f, 1f) },
                modifier = Modifier.fillMaxWidth(),
            )
            Text(
                text = strings.get(
                    locale,
                    "today.overtimeWeekly",
                    mapOf(
                        "count" to view.overtimeWeeklyCount,
                        "minutes" to view.overtimeWeeklyMinutes,
                    ),
                ),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }

        SectionCard {
            Text(
                text = strings.get(locale, "today.dailyHabits"),
                style = MaterialTheme.typography.titleMedium,
            )
            if (view.habits.isEmpty()) {
                Text(
                    text = strings.get(locale, "today.noHabits"),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                view.habits.forEach { habit ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(48.dp)
                            .clickable {
                                vm.toggleHabitLog(habit.habitId, view.dateKey, !habit.doneToday)
                            },
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Icon(
                                imageVector = if (habit.doneToday) {
                                    Icons.Rounded.CheckCircle
                                } else {
                                    Icons.Rounded.RadioButtonUnchecked
                                },
                                contentDescription = strings.get(
                                    locale,
                                    if (habit.doneToday) "today.markHabitIncomplete" else "today.markHabitDone",
                                    mapOf("title" to habit.title),
                                ),
                                tint = if (habit.doneToday) {
                                    MaterialTheme.colorScheme.primary
                                } else {
                                    MaterialTheme.colorScheme.onSurfaceVariant
                                },
                            )
                            Text(habit.title, style = MaterialTheme.typography.bodyMedium)
                        }
                        Text(
                            text = strings.get(
                                locale,
                                "today.habitCount",
                                mapOf("done" to habit.completedDays, "total" to habit.targetDays),
                            ),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }

    selectedBlock?.let { block ->
        BlockActionDialog(
            block = block,
            tomorrowKey = view?.tomorrowKey ?: block.dateKey,
            goals = view?.activeGoals.orEmpty(),
            strings = strings,
            locale = locale,
            onDismiss = { selectedBlock = null },
            onSaveStatus = { req ->
                vm.updateBlockStatus(req) { selectedBlock = null }
            },
            onReschedule = { req ->
                vm.rescheduleBlockTime(req) { selectedBlock = null }
            },
            onMove = { req ->
                vm.moveBlockToDate(req) { selectedBlock = null }
            },
        )
    }

    if (showAddDialog && view != null) {
        AddAdHocBlockDialog(
            dateKey = view.dateKey,
            shutdownClosed = view.isShutdownClosed,
            goals = view.activeGoals,
            strings = strings,
            locale = locale,
            onDismiss = { showAddDialog = false },
            onCreate = { req ->
                vm.addAdHocBlock(req) { showAddDialog = false }
            },
        )
    }

    if (showShutdownDialog && view != null) {
        AlertDialog(
            onDismissRequest = { showShutdownDialog = false },
            title = {
                Text(
                    strings.get(
                        locale,
                        "today.shutdownTitle",
                        mapOf("time" to Formatters.formatMinute(view.instance.shutdownMinute)),
                    ),
                )
            },
            text = {
                Text(
                    if (view.pendingProductiveBlocks.isEmpty()) {
                        strings.get(locale, "today.shutdownAllDone")
                    } else {
                        strings.get(
                            locale,
                            "today.shutdownPendingMany",
                            mapOf("count" to view.pendingProductiveBlocks.size),
                        )
                    },
                )
            },
            confirmButton = {
                Button(onClick = {
                    vm.completeDayShutdown(view.dateKey) { showShutdownDialog = false }
                }) {
                    Text(strings.get(locale, "today.reviewCloseDay"))
                }
            },
            dismissButton = {
                TextButton(onClick = { showShutdownDialog = false }) {
                    Text(strings.get(locale, "common.cancel"))
                }
            },
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BlockActionDialog(
    block: DayBlockFfi,
    tomorrowKey: String,
    goals: List<com.chuckvlix.kaizenflow.core.GoalFfi>,
    strings: SharedStrings,
    locale: com.chuckvlix.kaizenflow.data.AppLocale,
    onDismiss: () -> Unit,
    onSaveStatus: (UpdateBlockStatusReq) -> Unit,
    onReschedule: (RescheduleBlockReq) -> Unit,
    onMove: (MoveBlockReq) -> Unit,
) {
    var action by remember(block.id) { mutableStateOf("done") }
    var actualMinutes by remember(block.id) {
        mutableStateOf((block.actualMinutes.takeIf { it > 0 } ?: (block.endMinute - block.startMinute)).toString())
    }
    var startText by remember(block.id) { mutableStateOf(Formatters.formatMinute(block.startMinute)) }
    var endText by remember(block.id) { mutableStateOf(Formatters.formatMinute(block.endMinute)) }
    var targetDate by remember(block.id) { mutableStateOf(tomorrowKey) }
    var frictionTag by remember(block.id) { mutableStateOf(block.frictionTag.orEmpty()) }
    var frictionNote by remember(block.id) { mutableStateOf(block.frictionNote) }
    var goalId by remember(block.id) { mutableStateOf(block.goalId.orEmpty()) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(block.title) },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    listOf(
                        "done" to "block.optDone",
                        "partial" to "block.optPartial",
                        "reschedule" to "block.optReschedule",
                        "move" to "block.optMove",
                        "skipped" to "block.optSkip",
                        "planned" to "block.optPlanned",
                    ).forEach { (id, key) ->
                        FilterChip(
                            selected = action == id,
                            onClick = { action = id },
                            label = { Text(strings.get(locale, key)) },
                        )
                    }
                }

                if (action == "done" || action == "partial") {
                    OutlinedTextField(
                        value = actualMinutes,
                        onValueChange = { actualMinutes = it.filter(Char::isDigit) },
                        label = { Text(strings.get(locale, "block.actualMinutes")) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                if (action == "reschedule") {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(
                            value = startText,
                            onValueChange = { startText = it },
                            label = { Text(strings.get(locale, "block.startLabel")) },
                            singleLine = true,
                            modifier = Modifier.weight(1f),
                        )
                        OutlinedTextField(
                            value = endText,
                            onValueChange = { endText = it },
                            label = { Text(strings.get(locale, "block.endLabel")) },
                            singleLine = true,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }

                if (action == "move") {
                    OutlinedTextField(
                        value = targetDate,
                        onValueChange = { targetDate = it },
                        label = { Text(strings.get(locale, "block.targetDate")) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                if (goals.isNotEmpty() && action != "reschedule" && action != "move") {
                    Text(
                        text = strings.get(locale, "block.goalLabel"),
                        style = MaterialTheme.typography.labelMedium,
                    )
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        FilterChip(
                            selected = goalId.isEmpty(),
                            onClick = { goalId = "" },
                            label = { Text(strings.get(locale, "common.none")) },
                        )
                        goals.forEach { g ->
                            FilterChip(
                                selected = goalId == g.id,
                                onClick = { goalId = g.id },
                                label = { Text(g.title) },
                            )
                        }
                    }
                }

                Text(
                    text = strings.get(locale, "block.frictionOptional"),
                    style = MaterialTheme.typography.labelMedium,
                )
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    FilterChip(
                        selected = frictionTag.isEmpty(),
                        onClick = { frictionTag = "" },
                        label = { Text(strings.get(locale, "common.none")) },
                    )
                    Formatters.FRICTION_TAGS.forEach { tag ->
                        FilterChip(
                            selected = frictionTag == tag,
                            onClick = { frictionTag = tag },
                            label = { Text(Formatters.frictionLabel(tag, strings, locale)) },
                        )
                    }
                }
                OutlinedTextField(
                    value = frictionNote,
                    onValueChange = { frictionNote = it },
                    placeholder = { Text(strings.get(locale, "block.frictionNotePlaceholder")) },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            Button(onClick = {
                val tag = frictionTag.takeIf { it.isNotBlank() }
                when (action) {
                    "reschedule" -> {
                        val s = Formatters.parseTimeInput(startText) ?: return@Button
                        val e = Formatters.parseTimeInput(endText) ?: return@Button
                        onReschedule(
                            RescheduleBlockReq(
                                blockId = block.id,
                                startMinute = s,
                                endMinute = e,
                                frictionTag = tag,
                                frictionNote = frictionNote,
                            ),
                        )
                    }
                    "move" -> {
                        onMove(
                            MoveBlockReq(
                                blockId = block.id,
                                targetDateKey = targetDate.trim(),
                                frictionTag = tag,
                                frictionNote = frictionNote,
                                targetStart = null,
                                targetEnd = null,
                            ),
                        )
                    }
                    else -> {
                        onSaveStatus(
                            UpdateBlockStatusReq(
                                blockId = block.id,
                                status = action,
                                actualMinutes = if (action == "done" || action == "partial") {
                                    actualMinutes.toIntOrNull()
                                } else {
                                    null
                                },
                                frictionTag = tag,
                                frictionNote = frictionNote,
                                updateGoalId = true,
                                goalId = goalId.takeIf { it.isNotBlank() },
                            ),
                        )
                    }
                }
            }) {
                Text(strings.get(locale, "common.save"))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(strings.get(locale, "common.cancel"))
            }
        },
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AddAdHocBlockDialog(
    dateKey: String,
    shutdownClosed: Boolean,
    goals: List<com.chuckvlix.kaizenflow.core.GoalFfi>,
    strings: SharedStrings,
    locale: com.chuckvlix.kaizenflow.data.AppLocale,
    onDismiss: () -> Unit,
    onCreate: (AddAdHocBlockReq) -> Unit,
) {
    var title by remember { mutableStateOf("") }
    var category by remember { mutableStateOf("deep_work") }
    var color by remember { mutableStateOf("obsidian") }
    var startText by remember { mutableStateOf("09:00") }
    var endText by remember { mutableStateOf("10:00") }
    var goalId by remember { mutableStateOf("") }
    var isOvertime by remember { mutableStateOf(shutdownClosed) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(strings.get(locale, "addBlock.title")) },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedTextField(
                    value = title,
                    onValueChange = { title = it },
                    label = { Text(strings.get(locale, "addBlock.titlePlaceholder")) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = startText,
                        onValueChange = { startText = it },
                        label = { Text(strings.get(locale, "block.startLabel")) },
                        singleLine = true,
                        modifier = Modifier.weight(1f),
                    )
                    OutlinedTextField(
                        value = endText,
                        onValueChange = { endText = it },
                        label = { Text(strings.get(locale, "block.endLabel")) },
                        singleLine = true,
                        modifier = Modifier.weight(1f),
                    )
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Formatters.BLOCK_CATEGORIES.forEach { cat ->
                        FilterChip(
                            selected = category == cat,
                            onClick = { category = cat },
                            label = { Text(Formatters.categoryLabel(cat, strings, locale)) },
                        )
                    }
                }
                ColorSwatchPicker(
                    selectedColor = color,
                    strings = strings,
                    locale = locale,
                    onSelect = { color = it },
                )
                if (goals.isNotEmpty()) {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        FilterChip(
                            selected = goalId.isEmpty(),
                            onClick = { goalId = "" },
                            label = { Text(strings.get(locale, "common.none")) },
                        )
                        goals.forEach { g ->
                            FilterChip(
                                selected = goalId == g.id,
                                onClick = { goalId = g.id },
                                label = { Text(g.title) },
                            )
                        }
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = isOvertime, onCheckedChange = { isOvertime = it })
                    Text(
                        text = strings.get(locale, "today.overtimeBadge"),
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
            }
        },
        confirmButton = {
            Button(
                enabled = title.isNotBlank(),
                onClick = {
                    val s = Formatters.parseTimeInput(startText) ?: return@Button
                    val e = Formatters.parseTimeInput(endText) ?: return@Button
                    onCreate(
                        AddAdHocBlockReq(
                            dateKey = dateKey,
                            title = title.trim(),
                            category = category,
                            color = color,
                            startMinute = s,
                            endMinute = e,
                            goalId = goalId.takeIf { it.isNotBlank() },
                            isOvertime = isOvertime,
                        ),
                    )
                },
            ) {
                Text(strings.get(locale, "common.save"))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text(strings.get(locale, "common.cancel"))
            }
        },
    )
}
