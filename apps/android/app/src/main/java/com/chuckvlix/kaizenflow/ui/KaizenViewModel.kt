package com.chuckvlix.kaizenflow.ui

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.chuckvlix.kaizenflow.KaizenApplication
import com.chuckvlix.kaizenflow.core.AddAdHocBlockReq
import com.chuckvlix.kaizenflow.core.AddModeBlockReq
import com.chuckvlix.kaizenflow.core.BlockTemplateReq
import com.chuckvlix.kaizenflow.core.DayModeReq
import com.chuckvlix.kaizenflow.core.GoalReq
import com.chuckvlix.kaizenflow.core.GoalsViewFfi
import com.chuckvlix.kaizenflow.core.HabitReq
import com.chuckvlix.kaizenflow.core.KaizenViewFfi
import com.chuckvlix.kaizenflow.core.ModesViewFfi
import com.chuckvlix.kaizenflow.core.MoveBlockReq
import com.chuckvlix.kaizenflow.core.RescheduleBlockReq
import com.chuckvlix.kaizenflow.core.SaveReviewReq
import com.chuckvlix.kaizenflow.core.TodayViewFfi
import com.chuckvlix.kaizenflow.core.UpdateBlockStatusReq
import com.chuckvlix.kaizenflow.core.UpdateModeBlockReq
import com.chuckvlix.kaizenflow.data.AppLocale
import com.chuckvlix.kaizenflow.data.Formatters
import com.chuckvlix.kaizenflow.data.KaizenRepository
import com.chuckvlix.kaizenflow.data.SharedStrings
import com.chuckvlix.kaizenflow.data.SyncLiveState
import com.chuckvlix.kaizenflow.data.ThemeChoice
import com.chuckvlix.kaizenflow.data.ThemePreferences
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

enum class AppTab {
    TODAY,
    GOALS,
    KAIZEN,
    MODES,
    SETTINGS,
}

data class AppUiState(
    val booting: Boolean = true,
    val configError: String? = null,
    val signedIn: Boolean = false,
    val email: String? = null,
    val authBusy: Boolean = false,
    val authError: String? = null,
    val syncBusy: Boolean = false,
    val syncState: SyncLiveState = SyncLiveState(),
    val locale: AppLocale = AppLocale.EN,
    val themeChoice: ThemeChoice = ThemeChoice.SYSTEM,
    val activeTab: AppTab = AppTab.TODAY,
    val dayOffset: Long = 0L,
    val weekOffset: Long = 0L,
    val kaizenWindowWeeks: UInt = 12u,
    val todayView: TodayViewFfi? = null,
    val goalsView: GoalsViewFfi? = null,
    val modesView: ModesViewFfi? = null,
    val kaizenView: KaizenViewFfi? = null,
    val message: String? = null,
)

class KaizenViewModel(
    private val app: KaizenApplication,
    private val repo: KaizenRepository?,
) : ViewModel() {
    private val _state = MutableStateFlow(
        AppUiState(
            configError = app.configError,
            locale = SharedStrings.loadLocale(app),
            themeChoice = ThemePreferences.load(app),
        ),
    )
    val state: StateFlow<AppUiState> = _state.asStateFlow()

    init {
        if (repo == null) {
            _state.update { it.copy(booting = false) }
        } else {
            observeRuntime(repo)
            bootstrap(repo)
        }
    }

    private fun observeRuntime(repository: KaizenRepository) {
        viewModelScope.launch {
            repository.syncState.collect { live ->
                _state.update { it.copy(syncState = live) }
            }
        }
        viewModelScope.launch {
            var seenInitial = false
            repository.syncRevision.collect {
                if (!seenInitial) {
                    seenInitial = true
                    return@collect
                }
                if (_state.value.signedIn) {
                    refreshActiveTab()
                }
            }
        }
    }

    private fun bootstrap(repository: KaizenRepository) {
        viewModelScope.launch {
            try {
                val status = repository.getAccountStatus()
                _state.update {
                    it.copy(
                        booting = false,
                        signedIn = status.signedIn,
                        email = status.email,
                    )
                }
                if (status.signedIn) {
                    refreshActiveTab()
                    repository.runDueSync()
                }
            } catch (err: Exception) {
                _state.update {
                    it.copy(
                        booting = false,
                        configError = err.message ?: "Unable to initialize local database",
                    )
                }
            }
        }
    }

    fun clearMessage() {
        _state.update { it.copy(message = null) }
    }

    fun setLocale(locale: AppLocale) {
        SharedStrings.saveLocale(app, locale)
        _state.update { it.copy(locale = locale) }
    }

    fun setThemeChoice(choice: ThemeChoice) {
        ThemePreferences.save(app, choice)
        _state.update { it.copy(themeChoice = choice) }
    }

    fun selectTab(tab: AppTab) {
        _state.update { it.copy(activeTab = tab, message = null) }
        refreshActiveTab()
    }

    fun shiftDay(delta: Long) {
        _state.update { it.copy(dayOffset = it.dayOffset + delta) }
        refreshToday()
    }

    fun resetDay() {
        _state.update { it.copy(dayOffset = 0L) }
        refreshToday()
    }

    fun shiftWeek(delta: Long) {
        _state.update { it.copy(weekOffset = it.weekOffset + delta) }
        refreshKaizen()
    }

    fun resetWeek() {
        _state.update { it.copy(weekOffset = 0L) }
        refreshKaizen()
    }

    fun setKaizenWindow(weeks: UInt) {
        _state.update { it.copy(kaizenWindowWeeks = weeks) }
        refreshKaizen()
    }

    fun onForeground() {
        val repository = repo ?: return
        if (!_state.value.signedIn) return
        viewModelScope.launch {
            repository.onForeground()
            refreshActiveTab()
        }
    }

    fun signIn(email: String, password: String) {
        val repository = repo ?: return
        viewModelScope.launch {
            _state.update { it.copy(authBusy = true, authError = null) }
            try {
                val res = repository.signIn(email.trim(), password)
                _state.update {
                    it.copy(
                        authBusy = false,
                        signedIn = res.signedIn,
                        email = res.email,
                        activeTab = AppTab.TODAY,
                        dayOffset = 0L,
                        weekOffset = 0L,
                        message = res.syncError,
                    )
                }
                refreshActiveTab()
            } catch (err: Exception) {
                _state.update {
                    it.copy(authBusy = false, authError = err.message ?: "Sign in failed")
                }
            }
        }
    }

    fun signOut() {
        val repository = repo ?: return
        viewModelScope.launch {
            _state.update { it.copy(syncBusy = true) }
            try {
                repository.signOut()
                _state.update {
                    it.copy(
                        syncBusy = false,
                        signedIn = false,
                        email = null,
                        authError = null,
                        activeTab = AppTab.TODAY,
                        dayOffset = 0L,
                        weekOffset = 0L,
                        todayView = null,
                        goalsView = null,
                        modesView = null,
                        kaizenView = null,
                    )
                }
            } catch (err: Exception) {
                _state.update { it.copy(syncBusy = false, message = err.message) }
            }
        }
    }

    fun syncNow() {
        val repository = repo ?: return
        if (_state.value.syncBusy) return
        viewModelScope.launch {
            _state.update { it.copy(syncBusy = true) }
            try {
                val cycle = repository.syncNow()
                _state.update {
                    it.copy(
                        syncBusy = false,
                        message = cycle.error ?: app.strings.get(it.locale, "account.badgeSupabase"),
                    )
                }
                refreshActiveTab()
            } catch (err: Exception) {
                _state.update { it.copy(syncBusy = false, message = err.message) }
            }
        }
    }

    fun refreshActiveTab() {
        if (!_state.value.signedIn) return
        when (_state.value.activeTab) {
            AppTab.TODAY -> refreshToday()
            AppTab.GOALS -> refreshGoals()
            AppTab.KAIZEN -> refreshKaizen()
            AppTab.MODES -> refreshModes()
            AppTab.SETTINGS -> Unit
        }
    }

    private fun refreshToday() {
        val repository = repo ?: return
        val s = _state.value
        val dateKey = Formatters.addDaysLocal(Formatters.localDateKey(), s.dayOffset)
        viewModelScope.launch {
            runCatching { repository.getTodayView(dateKey, Formatters.localUtcOffsetMinutes()) }
                .onSuccess { view -> _state.update { it.copy(todayView = view) } }
                .onFailure { err -> _state.update { it.copy(message = err.message) } }
        }
    }

    private fun refreshGoals() {
        val repository = repo ?: return
        val dateKey = Formatters.localDateKey()
        viewModelScope.launch {
            runCatching { repository.getGoalsView(dateKey) }
                .onSuccess { view -> _state.update { it.copy(goalsView = view) } }
                .onFailure { err -> _state.update { it.copy(message = err.message) } }
        }
    }

    private fun refreshModes() {
        val repository = repo ?: return
        viewModelScope.launch {
            runCatching { repository.getModesView() }
                .onSuccess { view -> _state.update { it.copy(modesView = view) } }
                .onFailure { err -> _state.update { it.copy(message = err.message) } }
        }
    }

    private fun refreshKaizen() {
        val repository = repo ?: return
        val s = _state.value
        val anchorKey = Formatters.addDaysLocal(Formatters.localDateKey(), s.weekOffset * 7L)
        viewModelScope.launch {
            runCatching { repository.getKaizenView(anchorKey, s.kaizenWindowWeeks) }
                .onSuccess { view -> _state.update { it.copy(kaizenView = view) } }
                .onFailure { err -> _state.update { it.copy(message = err.message) } }
        }
    }

    private fun runMutation(
        action: suspend (KaizenRepository) -> Unit,
        onSuccessRefresh: () -> Unit = ::refreshActiveTab,
        onDone: (() -> Unit)? = null,
    ) {
        val repository = repo ?: return
        viewModelScope.launch {
            try {
                action(repository)
                onSuccessRefresh()
                onDone?.invoke()
            } catch (err: Exception) {
                _state.update { it.copy(message = err.message ?: app.strings.get(it.locale, "common.saveError")) }
            }
        }
    }

    // Today actions
    fun switchDayMode(dateKey: String, modeId: String) =
        runMutation({ it.switchDayMode(dateKey, modeId) }, ::refreshToday)

    fun updateBlockStatus(req: UpdateBlockStatusReq, onDone: () -> Unit = {}) =
        runMutation({ it.updateBlockStatus(req) }, ::refreshToday, onDone)

    fun rescheduleBlockTime(req: RescheduleBlockReq, onDone: () -> Unit = {}) =
        runMutation({ it.rescheduleBlockTime(req) }, ::refreshToday, onDone)

    fun moveBlockToDate(req: MoveBlockReq, onDone: () -> Unit = {}) =
        runMutation({ it.moveBlockToDate(req) }, ::refreshToday, onDone)

    fun addAdHocBlock(req: AddAdHocBlockReq, onDone: () -> Unit = {}) =
        runMutation({ it.addAdHocBlock(req) }, ::refreshToday, onDone)

    fun completeDayShutdown(dateKey: String, onDone: () -> Unit = {}) =
        runMutation({ it.completeDayShutdown(dateKey) }, ::refreshToday, onDone)

    fun toggleHabitLog(habitId: String, dateKey: String, completed: Boolean) =
        runMutation({ it.toggleHabitLog(habitId, dateKey, completed) }, ::refreshToday)

    // Goals actions
    fun createGoalArea(name: String, onDone: () -> Unit = {}) =
        runMutation({ it.createGoalArea(name) }, ::refreshGoals, onDone)

    fun updateGoalArea(areaId: String, name: String, onDone: () -> Unit = {}) =
        runMutation({ it.updateGoalArea(areaId, name) }, ::refreshGoals, onDone)

    fun deleteGoalArea(areaId: String, onDone: () -> Unit = {}) =
        runMutation({ it.deleteGoalArea(areaId) }, ::refreshGoals, onDone)

    fun createGoal(req: GoalReq, onDone: () -> Unit = {}) =
        runMutation({ it.createGoal(req) }, ::refreshGoals, onDone)

    fun updateGoal(goalId: String, req: GoalReq, onDone: () -> Unit = {}) =
        runMutation({ it.updateGoal(goalId, req) }, ::refreshGoals, onDone)

    fun setGoalCompleted(goalId: String, completed: Boolean) =
        runMutation({ it.setGoalCompleted(goalId, completed) }, ::refreshGoals)

    fun archiveGoal(goalId: String) =
        runMutation({ it.archiveGoal(goalId) }, ::refreshGoals)

    fun deleteGoal(goalId: String, onDone: () -> Unit = {}) =
        runMutation({ it.deleteGoal(goalId) }, ::refreshGoals, onDone)

    fun reorderGoals(sourceId: String, targetId: String) =
        runMutation({ it.reorderGoals(sourceId, targetId) }, ::refreshGoals)

    // Modes, templates & habits actions
    fun createDayMode(req: DayModeReq, onDone: () -> Unit = {}) =
        runMutation({ it.createDayMode(req) }, ::refreshModes, onDone)

    fun updateDayMode(modeId: String, req: DayModeReq, onDone: () -> Unit = {}) =
        runMutation({ it.updateDayMode(modeId, req) }, ::refreshModes, onDone)

    fun deleteDayMode(modeId: String, onDone: () -> Unit = {}) =
        runMutation({ it.deleteDayMode(modeId) }, ::refreshModes, onDone)

    fun createBlockTemplate(req: BlockTemplateReq, onDone: () -> Unit = {}) =
        runMutation({ it.createBlockTemplate(req) }, ::refreshModes, onDone)

    fun updateBlockTemplate(templateId: String, req: BlockTemplateReq, onDone: () -> Unit = {}) =
        runMutation({ it.updateBlockTemplate(templateId, req) }, ::refreshModes, onDone)

    fun deleteBlockTemplate(templateId: String, onDone: () -> Unit = {}) =
        runMutation({ it.deleteBlockTemplate(templateId) }, ::refreshModes, onDone)

    fun addModeBlock(req: AddModeBlockReq, onDone: () -> Unit = {}) =
        runMutation({ it.addModeBlock(req) }, ::refreshModes, onDone)

    fun updateModeBlock(req: UpdateModeBlockReq, onDone: () -> Unit = {}) =
        runMutation({ it.updateModeBlock(req) }, ::refreshModes, onDone)

    fun deleteModeBlock(blockId: String, onDone: () -> Unit = {}) =
        runMutation({ it.deleteModeBlock(blockId) }, ::refreshModes, onDone)

    fun createHabit(req: HabitReq, onDone: () -> Unit = {}) =
        runMutation({ it.createHabit(req) }, ::refreshModes, onDone)

    fun updateHabit(habitId: String, req: HabitReq, onDone: () -> Unit = {}) =
        runMutation({ it.updateHabit(habitId, req) }, ::refreshModes, onDone)

    fun archiveHabit(habitId: String) =
        runMutation({ it.archiveHabit(habitId) }, ::refreshModes)

    fun reorderHabits(sourceId: String, targetId: String) =
        runMutation({ it.reorderHabits(sourceId, targetId) }, ::refreshModes)

    // Kaizen review
    fun saveKaizenReview(req: SaveReviewReq, onDone: () -> Unit = {}) =
        runMutation({ it.saveKaizenReview(req) }, ::refreshKaizen, onDone)

    class Factory(private val app: KaizenApplication) : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T {
            return KaizenViewModel(app, app.repository) as T
        }
    }
}
