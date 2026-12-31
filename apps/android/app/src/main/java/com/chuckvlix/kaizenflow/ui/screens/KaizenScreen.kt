package com.chuckvlix.kaizenflow.ui.screens

import androidx.compose.foundation.Canvas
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
import androidx.compose.material.icons.rounded.ChevronLeft
import androidx.compose.material.icons.rounded.ChevronRight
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
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.chuckvlix.kaizenflow.core.SaveReviewReq
import com.chuckvlix.kaizenflow.data.Formatters
import com.chuckvlix.kaizenflow.data.SharedStrings
import com.chuckvlix.kaizenflow.ui.AppUiState
import com.chuckvlix.kaizenflow.ui.KaizenViewModel
import com.chuckvlix.kaizenflow.ui.theme.LocalIsDarkTheme
import androidx.compose.ui.graphics.Color

@Composable
fun KaizenScreen(
    state: AppUiState,
    strings: SharedStrings,
    vm: KaizenViewModel,
) {
    val locale = state.locale
    val view = state.kaizenView
    val isDark = LocalIsDarkTheme.current

    var keepNote by remember { mutableStateOf("") }
    var adjustNote by remember { mutableStateOf("") }
    var savedFlag by remember { mutableStateOf(false) }

    LaunchedEffect(view?.weekStartKey, view?.review?.keepNote, view?.review?.adjustNote) {
        keepNote = view?.review?.keepNote.orEmpty()
        adjustNote = view?.review?.adjustNote.orEmpty()
        savedFlag = false
    }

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
                text = strings.get(locale, "kaizen.title"),
                style = MaterialTheme.typography.headlineSmall,
            )
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = { vm.shiftWeek(-1L) }) {
                    Icon(
                        Icons.Rounded.ChevronLeft,
                        contentDescription = strings.get(locale, "kaizen.prevWeekAria"),
                    )
                }
                TextButton(onClick = vm::resetWeek) {
                    Text(strings.get(locale, "common.thisWeek"))
                }
                IconButton(onClick = { vm.shiftWeek(1L) }) {
                    Icon(
                        Icons.Rounded.ChevronRight,
                        contentDescription = strings.get(locale, "kaizen.nextWeekAria"),
                    )
                }
            }
        }

        if (view == null) {
            SectionCard {
                Text(
                    text = strings.get(locale, "kaizen.loadErrorMsg"),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            return@Column
        }

        Text(
            text = strings.get(
                locale,
                "kaizen.weekOf",
                mapOf("week" to Formatters.formatDateHeading(view.weekStartKey, locale)),
            ),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            MetricCard(
                label = strings.get(locale, "kaizen.goalAdherence"),
                value = Formatters.formatPercent(view.summary.overallGoalRatio),
                modifier = Modifier.weight(1f),
            )
            MetricCard(
                label = strings.get(locale, "kaizen.habitConsistency"),
                value = Formatters.formatPercent(view.summary.overallHabitRatio),
                modifier = Modifier.weight(1f),
            )
            MetricCard(
                label = strings.get(locale, "kaizen.overtimeLoad"),
                value = "${view.summary.overtimeBlocks} (${Formatters.formatMinutesCompact(view.summary.overtimeMinutes)})",
                modifier = Modifier.weight(1f),
            )
        }

        SectionCard {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column {
                    Text(
                        text = strings.get(locale, "kaizen.trendTitle"),
                        style = MaterialTheme.typography.titleMedium,
                    )
                    Text(
                        text = strings.get(
                            locale,
                            "kaizen.trendSubtitle",
                            mapOf(
                                "count" to view.trend.windowWeeks,
                                "active" to view.trend.activeWeeks,
                            ),
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    listOf(4u to "kaizen.win4", 12u to "kaizen.win12", 24u to "kaizen.win24")
                        .forEach { (w, key) ->
                            FilterChip(
                                selected = state.kaizenWindowWeeks == w,
                                onClick = { vm.setKaizenWindow(w) },
                                label = { Text(strings.get(locale, key)) },
                            )
                        }
                }
            }

            val pts = view.trend.points
            val maxMinutes = maxOf(60, pts.maxOfOrNull { it.productiveMinutes } ?: 60)
            val blocksColor = if (isDark) Color(0xFFF2F3F5) else Color(0xFF111214)
            val habitsColor = if (isDark) Color(0xFF9BA1AD) else Color(0xFF5E626A)
            val hoursColor = if (isDark) Color(0xFF2A2F38) else Color(0xFFDCDFE5)
            val gridColor = if (isDark) Color(0xFF23272F) else Color(0xFFE6E8EC)
            val chartDesc = strings.get(
                locale,
                "kaizen.trendChartAria",
                mapOf("count" to view.trend.windowWeeks),
            )

            Canvas(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(160.dp)
                    .semantics { contentDescription = chartDesc },
            ) {
                if (pts.isEmpty()) return@Canvas
                val w = size.width
                val h = size.height
                val padX = 16f
                val padY = 12f
                val innerW = w - padX * 2
                val innerH = h - padY * 2

                for (i in 0..2) {
                    val y = padY + innerH * (i / 2f)
                    drawLine(gridColor, Offset(padX, y), Offset(w - padX, y), strokeWidth = 1f)
                }

                val step = if (pts.size > 1) innerW / (pts.size - 1) else innerW
                val barWidth = (innerW / pts.size.coerceAtLeast(1)) * 0.45f
                pts.forEachIndexed { idx, p ->
                    val cx = if (pts.size > 1) padX + idx * step else w / 2f
                    val barH = (p.productiveMinutes.toFloat() / maxMinutes.toFloat()) * innerH
                    drawRect(
                        color = hoursColor,
                        topLeft = Offset(cx - barWidth / 2f, padY + innerH - barH),
                        size = Size(barWidth, barH),
                    )
                }

                val blockPath = Path()
                val habitPath = Path()
                pts.forEachIndexed { idx, p ->
                    val cx = if (pts.size > 1) padX + idx * step else w / 2f
                    val by = padY + innerH * (1f - p.blockCompletionRatio.toFloat().coerceIn(0f, 1f))
                    val hy = padY + innerH * (1f - p.habitConsistencyRatio.toFloat().coerceIn(0f, 1f))
                    if (idx == 0) {
                        blockPath.moveTo(cx, by)
                        habitPath.moveTo(cx, hy)
                    } else {
                        blockPath.lineTo(cx, by)
                        habitPath.lineTo(cx, hy)
                    }
                }
                drawPath(blockPath, color = blocksColor, style = Stroke(width = 4f, cap = StrokeCap.Round))
                drawPath(habitPath, color = habitsColor, style = Stroke(width = 3f, cap = StrokeCap.Round))
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = "${strings.get(locale, "kaizen.trendAvgBlocks")}: ${view.trend.avgBlockPercent}%",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                Text(
                    text = "${strings.get(locale, "kaizen.trendAvgHabits")}: ${view.trend.avgHabitPercent}%",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    text = Formatters.formatMinutesCompact(view.trend.totalProductiveMinutes),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }

        SectionCard {
            Text(
                text = strings.get(locale, "kaizen.weeklyGoals"),
                style = MaterialTheme.typography.titleMedium,
            )
            if (view.goalProgress.isEmpty()) {
                Text(
                    text = strings.get(locale, "common.none"),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                view.goalProgress.forEach { gp ->
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Text(gp.title, style = MaterialTheme.typography.bodyMedium)
                            Text(
                                text = "${gp.earned}/${gp.target} · ${Formatters.formatPercent(gp.ratio)}",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        LinearProgressIndicator(
                            progress = { gp.ratio.toFloat().coerceIn(0f, 1f) },
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }
        }

        SectionCard {
            Text(
                text = strings.get(locale, "kaizen.frictionSignals"),
                style = MaterialTheme.typography.titleMedium,
            )
            Text(
                text = strings.get(
                    locale,
                    "kaizen.deviationCounts",
                    mapOf(
                        "moved" to view.summary.movedBlocks,
                        "partial" to view.summary.partialBlocks,
                        "skipped" to view.summary.skippedBlocks,
                    ),
                ),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (view.summary.frictionStats.isEmpty()) {
                Text(
                    text = strings.get(locale, "kaizen.noFriction"),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                view.summary.frictionStats.forEach { stat ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = Formatters.frictionLabel(stat.tag, strings, locale),
                            style = MaterialTheme.typography.bodyMedium,
                        )
                        PillBadge(text = stat.count.toString())
                    }
                }
            }
        }

        SectionCard {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = strings.get(locale, "kaizen.notesTitle"),
                    style = MaterialTheme.typography.titleMedium,
                )
                if (savedFlag) {
                    PillBadge(
                        text = strings.get(locale, "kaizen.saved"),
                        containerColor = MaterialTheme.colorScheme.primary,
                        contentColor = MaterialTheme.colorScheme.onPrimary,
                    )
                }
            }
            OutlinedTextField(
                value = keepNote,
                onValueChange = {
                    keepNote = it
                    savedFlag = false
                },
                modifier = Modifier.fillMaxWidth(),
                label = { Text(strings.get(locale, "kaizen.keepLabel")) },
                placeholder = { Text(strings.get(locale, "kaizen.keepPlaceholder")) },
                minLines = 2,
            )
            OutlinedTextField(
                value = adjustNote,
                onValueChange = {
                    adjustNote = it
                    savedFlag = false
                },
                modifier = Modifier.fillMaxWidth(),
                label = { Text(strings.get(locale, "kaizen.adjustLabel")) },
                placeholder = { Text(strings.get(locale, "kaizen.adjustPlaceholder")) },
                minLines = 2,
            )
            Button(
                onClick = {
                    vm.saveKaizenReview(
                        SaveReviewReq(
                            weekStartKey = view.weekStartKey,
                            keepNote = keepNote,
                            adjustNote = adjustNote,
                        ),
                        onDone = { savedFlag = true },
                    )
                },
                modifier = Modifier.fillMaxWidth().height(48.dp),
                shape = RoundedCornerShape(10.dp),
            ) {
                Text(strings.get(locale, "kaizen.saveReview"))
            }
        }
    }
}

@Composable
private fun MetricCard(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
) {
    SectionCard(modifier = modifier) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 2,
        )
        Text(
            text = value,
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.onSurface,
        )
    }
}
