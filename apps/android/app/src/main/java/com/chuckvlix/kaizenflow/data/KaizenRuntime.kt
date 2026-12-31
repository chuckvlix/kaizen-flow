package com.chuckvlix.kaizenflow.data

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import com.chuckvlix.kaizenflow.BuildConfig
import com.chuckvlix.kaizenflow.core.AndroidSyncEventListener
import com.chuckvlix.kaizenflow.core.KaizenCore
import com.chuckvlix.kaizenflow.core.SyncDirectiveKind
import com.chuckvlix.kaizenflow.core.SyncEventFfi
import com.chuckvlix.kaizenflow.core.SyncEventKind
import com.chuckvlix.kaizenflow.core.SyncStatusFfi
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class SyncLiveState(
    val status: SyncStatusFfi = SyncStatusFfi.IDLE,
    val pendingCount: UInt = 0u,
    val lastSyncedAt: Long = 0L,
    val lastError: String? = null,
)

/**
 * Process-wide holder for the single `KaizenCore` instance, SQLite handle, and event stream.
 */
class KaizenRuntime private constructor(
    appContext: Context,
    val core: KaizenCore,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val _syncState = MutableStateFlow(SyncLiveState())
    val syncState: StateFlow<SyncLiveState> = _syncState.asStateFlow()

    private val _syncRevision = MutableStateFlow(0)
    val syncRevision: StateFlow<Int> = _syncRevision.asStateFlow()

    init {
        registerConnectivityListener(appContext)
    }

    fun updateSyncState(transform: (SyncLiveState) -> SyncLiveState) {
        _syncState.update(transform)
    }

    fun notifyDataSynced() {
        _syncRevision.update { it + 1 }
    }

    private fun handleEvent(event: SyncEventFfi) {
        _syncState.update { current ->
            when (event.kind) {
                SyncEventKind.DIRTY -> current.copy(
                    status = SyncStatusFfi.PENDING,
                    pendingCount = event.pendingCount ?: current.pendingCount,
                )
                SyncEventKind.SYNC_STARTED -> current.copy(status = SyncStatusFfi.SYNCING)
                SyncEventKind.SYNC_SUCCEEDED -> {
                    val remaining = event.pendingCount ?: 0u
                    current.copy(
                        status = if (remaining > 0u) SyncStatusFfi.PENDING else SyncStatusFfi.SYNCED,
                        pendingCount = remaining,
                        lastSyncedAt = event.report?.lastSyncedAt ?: current.lastSyncedAt,
                        lastError = null,
                    )
                }
                SyncEventKind.OFFLINE -> current.copy(
                    status = SyncStatusFfi.OFFLINE,
                    pendingCount = event.pendingCount ?: current.pendingCount,
                    lastError = null,
                )
                SyncEventKind.SYNC_FAILED -> current.copy(
                    status = SyncStatusFfi.ERROR,
                    pendingCount = event.pendingCount ?: current.pendingCount,
                    lastError = event.message ?: "Sync failed",
                )
            }
        }
    }

    private fun registerConnectivityListener(context: Context) {
        val cm = context.getSystemService(ConnectivityManager::class.java) ?: return
        runCatching {
            cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    scope.launch {
                        runCatching {
                            val status = core.getAccountStatus()
                            if (!status.signedIn) return@launch
                            val directive = core.onConnectivityRestored()
                            if (directive.kind == SyncDirectiveKind.RUN_NOW) {
                                val cycle = core.runDueSync()
                                _syncState.update {
                                    it.copy(
                                        status = cycle.status,
                                        pendingCount = cycle.report?.pendingRemaining ?: it.pendingCount,
                                        lastSyncedAt = cycle.report?.lastSyncedAt ?: it.lastSyncedAt,
                                        lastError = cycle.error,
                                    )
                                }
                                if (cycle.executed && cycle.error == null && (cycle.report?.pulled ?: 0u) > 0u) {
                                    notifyDataSynced()
                                }
                            }
                        }
                    }
                }
            })
        }
    }

    companion object {
        private const val DB_NAME = "kaizen_flow_v5.db"

        @Volatile
        private var instance: KaizenRuntime? = null

        fun configMissingMessage(): String? {
            if (BuildConfig.SUPABASE_URL.isBlank() || BuildConfig.SUPABASE_KEY.isBlank()) {
                return "Missing SUPABASE_URL or SUPABASE_KEY. Configure them in apps/android/local.properties or root .env.local before building."
            }
            return null
        }

        fun getOrNull(context: Context): KaizenRuntime? {
            if (configMissingMessage() != null) return null
            instance?.let { return it }
            synchronized(this) {
                instance?.let { return it }
                val appContext = context.applicationContext
                val dbFile = appContext.getDatabasePath(DB_NAME)
                dbFile.parentFile?.mkdirs()
                val holder = AtomicReference<KaizenRuntime?>(null)
                val listener = object : AndroidSyncEventListener {
                    override fun onSyncEvent(event: SyncEventFfi) {
                        holder.get()?.handleEvent(event)
                    }
                }
                val core = KaizenCore(
                    dbPath = dbFile.absolutePath,
                    supabaseUrl = BuildConfig.SUPABASE_URL,
                    supabaseKey = BuildConfig.SUPABASE_KEY,
                    sessionStore = KeystoreSessionStore(appContext),
                    listener = listener,
                )
                return KaizenRuntime(appContext, core).also {
                    holder.set(it)
                    instance = it
                }
            }
        }
    }
}
