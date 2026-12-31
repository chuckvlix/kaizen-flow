package com.chuckvlix.kaizenflow.data

import android.content.Context
import com.chuckvlix.kaizenflow.core.AccountStatusFfi
import com.chuckvlix.kaizenflow.core.AddAdHocBlockReq
import com.chuckvlix.kaizenflow.core.AddModeBlockReq
import com.chuckvlix.kaizenflow.core.BlockTemplateReq
import com.chuckvlix.kaizenflow.core.CreateOutcomeFfi
import com.chuckvlix.kaizenflow.core.DayModeReq
import com.chuckvlix.kaizenflow.core.GoalReq
import com.chuckvlix.kaizenflow.core.GoalsViewFfi
import com.chuckvlix.kaizenflow.core.HabitReq
import com.chuckvlix.kaizenflow.core.KaizenViewFfi
import com.chuckvlix.kaizenflow.core.ModesViewFfi
import com.chuckvlix.kaizenflow.core.MoveBlockReq
import com.chuckvlix.kaizenflow.core.MutationOutcomeFfi
import com.chuckvlix.kaizenflow.core.RescheduleBlockReq
import com.chuckvlix.kaizenflow.core.SaveReviewReq
import com.chuckvlix.kaizenflow.core.SignInResultFfi
import com.chuckvlix.kaizenflow.core.SyncCycleFfi
import com.chuckvlix.kaizenflow.core.SyncDirectiveFfi
import com.chuckvlix.kaizenflow.core.SyncDirectiveKind
import com.chuckvlix.kaizenflow.core.SyncStatusFfi
import com.chuckvlix.kaizenflow.core.TodayViewFfi
import com.chuckvlix.kaizenflow.core.UpdateBlockStatusReq
import com.chuckvlix.kaizenflow.core.UpdateModeBlockReq
import com.chuckvlix.kaizenflow.sync.SyncScheduler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Thread-safe repository dispatching all UniFFI calls onto `Dispatchers.IO` and routing every
 * `SyncDirectiveFfi` into both an in-process timer and guaranteed `WorkManager` scheduling.
 */
class KaizenRepository(
    context: Context,
    private val runtime: KaizenRuntime,
) {
    private val appContext = context.applicationContext
    private val core = runtime.core
    private val syncScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val timerLock = Any()
    private var timerJob: Job? = null

    @Volatile
    private var signedIn: Boolean = false

    val syncState: StateFlow<SyncLiveState> = runtime.syncState
    val syncRevision: StateFlow<Int> = runtime.syncRevision

    private fun replaceTimerJob(newJob: Job?) {
        synchronized(timerLock) {
            timerJob?.cancel()
            timerJob = newJob
        }
    }

    private fun handleDirective(directive: SyncDirectiveFfi) {
        if (!signedIn) return
        when (directive.kind) {
            SyncDirectiveKind.NONE -> Unit
            SyncDirectiveKind.RUN_NOW -> {
                replaceTimerJob(
                    syncScope.launch {
                        runDueSync()
                    },
                )
                SyncScheduler.enqueueOutboxSync(appContext, delayMs = 0L)
            }
            SyncDirectiveKind.SCHEDULE_TIMER -> {
                val delayMs = (directive.delayMs ?: 1_500L).coerceAtLeast(0L)
                replaceTimerJob(
                    syncScope.launch {
                        delay(delayMs)
                        val next = core.onTimerFired()
                        if (next.kind == SyncDirectiveKind.RUN_NOW) {
                            runDueSync()
                        } else if (next.kind == SyncDirectiveKind.SCHEDULE_TIMER) {
                            handleDirective(next)
                        }
                    },
                )
                SyncScheduler.enqueueOutboxSync(appContext, delayMs = maxOf(delayMs, 5_000L))
            }
        }
    }

    private suspend fun <T> io(block: () -> T): T = withContext(Dispatchers.IO) { block() }

    private suspend fun mutate(block: () -> MutationOutcomeFfi) {
        val outcome = io(block)
        handleDirective(outcome.syncDirective)
    }

    private suspend fun create(block: () -> CreateOutcomeFfi): String {
        val outcome = io(block)
        handleDirective(outcome.syncDirective)
        return outcome.id
    }

    suspend fun getAccountStatus(): AccountStatusFfi = io {
        val status = core.getAccountStatus()
        signedIn = status.signedIn
        runtime.updateSyncState {
            SyncLiveState(
                status = status.syncStatus,
                pendingCount = status.pendingCount,
                lastSyncedAt = status.lastSyncedAt,
                lastError = status.lastError,
            )
        }
        if (signedIn) {
            SyncScheduler.ensurePeriodicSync(appContext)
        }
        status
    }

    suspend fun signIn(email: String, password: String): SignInResultFfi = io {
        val res = core.signIn(email, password)
        signedIn = res.signedIn
        runtime.updateSyncState {
            it.copy(
                status = if (res.syncError != null) SyncStatusFfi.ERROR else SyncStatusFfi.SYNCED,
                pendingCount = res.syncReport?.pendingRemaining ?: it.pendingCount,
                lastSyncedAt = res.syncReport?.lastSyncedAt ?: it.lastSyncedAt,
                lastError = res.syncError,
            )
        }
        if (signedIn) {
            SyncScheduler.ensurePeriodicSync(appContext)
        }
        res
    }

    suspend fun signOut() = io {
        replaceTimerJob(null)
        signedIn = false
        SyncScheduler.cancelAllSync(appContext)
        core.signOut()
        runtime.updateSyncState { SyncLiveState() }
    }

    suspend fun onForeground() {
        if (!signedIn) return
        val directive = io { core.onForeground() }
        handleDirective(directive)
    }

    suspend fun runDueSync(): SyncCycleFfi? {
        if (!signedIn) return null
        return try {
            val cycle = io { core.runDueSync() }
            runtime.updateSyncState {
                it.copy(
                    status = cycle.status,
                    pendingCount = cycle.report?.pendingRemaining ?: it.pendingCount,
                    lastSyncedAt = cycle.report?.lastSyncedAt ?: it.lastSyncedAt,
                    lastError = cycle.error,
                )
            }
            if (cycle.executed && cycle.error == null && (cycle.report?.pulled ?: 0u) > 0u) {
                runtime.notifyDataSynced()
            }
            handleDirective(cycle.nextDirective)
            cycle
        } catch (err: Exception) {
            runtime.updateSyncState {
                it.copy(status = SyncStatusFfi.ERROR, lastError = err.message ?: "Sync failed")
            }
            null
        }
    }

    suspend fun syncNow(): SyncCycleFfi = io {
        val cycle = core.syncNow()
        runtime.updateSyncState {
            it.copy(
                status = cycle.status,
                pendingCount = cycle.report?.pendingRemaining ?: it.pendingCount,
                lastSyncedAt = cycle.report?.lastSyncedAt ?: it.lastSyncedAt,
                lastError = cycle.error,
            )
        }
        if (cycle.executed && cycle.error == null) {
            runtime.notifyDataSynced()
        }
        handleDirective(cycle.nextDirective)
        cycle
    }

    // --- Queries ---

    suspend fun getTodayView(dateKey: String, utcOffsetMinutes: Int): TodayViewFfi =
        io { core.getTodayView(dateKey, utcOffsetMinutes) }

    suspend fun getGoalsView(dateKey: String): GoalsViewFfi =
        io { core.getGoalsView(dateKey) }

    suspend fun getModesView(): ModesViewFfi =
        io { core.getModesView() }

    suspend fun getKaizenView(anchorDateKey: String, windowWeeks: UInt): KaizenViewFfi =
        io { core.getKaizenView(anchorDateKey, windowWeeks) }

    // --- Today Mutations ---

    suspend fun switchDayMode(dateKey: String, modeId: String) =
        mutate { core.switchDayMode(dateKey, modeId) }

    suspend fun updateBlockStatus(req: UpdateBlockStatusReq) =
        mutate { core.updateBlockStatus(req) }

    suspend fun rescheduleBlockTime(req: RescheduleBlockReq) =
        mutate { core.rescheduleBlockTime(req) }

    suspend fun moveBlockToDate(req: MoveBlockReq) =
        mutate { core.moveBlockToDate(req) }

    suspend fun addAdHocBlock(req: AddAdHocBlockReq): String =
        create { core.addAdHocBlock(req) }

    suspend fun completeDayShutdown(dateKey: String) =
        mutate { core.completeDayShutdown(dateKey) }

    suspend fun toggleHabitLog(habitId: String, dateKey: String, completed: Boolean) =
        mutate { core.toggleHabitLog(habitId, dateKey, completed) }

    // --- Goals & Areas ---

    suspend fun createGoalArea(name: String): String =
        create { core.createGoalArea(name) }

    suspend fun updateGoalArea(areaId: String, name: String) =
        mutate { core.updateGoalArea(areaId, name) }

    suspend fun deleteGoalArea(areaId: String) =
        mutate { core.deleteGoalArea(areaId) }

    suspend fun createGoal(req: GoalReq): String =
        create { core.createGoal(req) }

    suspend fun updateGoal(goalId: String, req: GoalReq) =
        mutate { core.updateGoal(goalId, req) }

    suspend fun setGoalCompleted(goalId: String, completed: Boolean) =
        mutate { core.setGoalCompleted(goalId, completed) }

    suspend fun archiveGoal(goalId: String) =
        mutate { core.archiveGoal(goalId) }

    suspend fun deleteGoal(goalId: String) =
        mutate { core.deleteGoal(goalId) }

    suspend fun reorderGoals(sourceGoalId: String, targetGoalId: String) =
        mutate { core.reorderGoals(sourceGoalId, targetGoalId) }

    // --- Modes, Templates & Habits ---

    suspend fun createDayMode(req: DayModeReq): String =
        create { core.createDayMode(req) }

    suspend fun updateDayMode(modeId: String, req: DayModeReq) =
        mutate { core.updateDayMode(modeId, req) }

    suspend fun deleteDayMode(modeId: String) =
        mutate { core.deleteDayMode(modeId) }

    suspend fun createBlockTemplate(req: BlockTemplateReq): String =
        create { core.createBlockTemplate(req) }

    suspend fun updateBlockTemplate(templateId: String, req: BlockTemplateReq) =
        mutate { core.updateBlockTemplate(templateId, req) }

    suspend fun deleteBlockTemplate(templateId: String) =
        mutate { core.deleteBlockTemplate(templateId) }

    suspend fun addModeBlock(req: AddModeBlockReq): String =
        create { core.addModeBlock(req) }

    suspend fun updateModeBlockTime(blockId: String, startMinute: Int, endMinute: Int) =
        mutate { core.updateModeBlockTime(blockId, startMinute, endMinute) }

    suspend fun updateModeBlock(req: UpdateModeBlockReq) =
        mutate { core.updateModeBlock(req) }

    suspend fun deleteModeBlock(blockId: String) =
        mutate { core.deleteModeBlock(blockId) }

    suspend fun createHabit(req: HabitReq): String =
        create { core.createHabit(req) }

    suspend fun updateHabit(habitId: String, req: HabitReq) =
        mutate { core.updateHabit(habitId, req) }

    suspend fun archiveHabit(habitId: String) =
        mutate { core.archiveHabit(habitId) }

    suspend fun reorderHabits(sourceHabitId: String, targetHabitId: String) =
        mutate { core.reorderHabits(sourceHabitId, targetHabitId) }

    // --- Kaizen ---

    suspend fun saveKaizenReview(req: SaveReviewReq) =
        mutate { core.saveKaizenReview(req) }
}
