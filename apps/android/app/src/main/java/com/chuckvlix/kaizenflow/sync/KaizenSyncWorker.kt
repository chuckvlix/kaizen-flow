package com.chuckvlix.kaizenflow.sync

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.chuckvlix.kaizenflow.core.SyncDirectiveKind
import com.chuckvlix.kaizenflow.data.KaizenRuntime
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Background worker invoked by WorkManager when connectivity is available or the outbox is dirty.
 */
class KaizenSyncWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val runtime = KaizenRuntime.getOrNull(applicationContext) ?: return@withContext Result.success()
        try {
            val status = runtime.core.getAccountStatus()
            if (!status.signedIn) {
                return@withContext Result.success()
            }

            runtime.core.onConnectivityRestored()
            val cycle = runtime.core.runDueSync()
            if (cycle.executed && cycle.error == null && (cycle.report?.pulled ?: 0u) > 0u) {
                runtime.notifyDataSynced()
            }

            val pending = cycle.report?.pendingRemaining ?: status.pendingCount
            when {
                cycle.error != null && pending > 0u -> Result.retry()
                cycle.nextDirective.kind == SyncDirectiveKind.SCHEDULE_TIMER -> {
                    val delay = (cycle.nextDirective.delayMs ?: 2_000L).coerceAtLeast(1_000L)
                    SyncScheduler.enqueueOutboxSync(applicationContext, delay)
                    Result.success()
                }
                else -> Result.success()
            }
        } catch (_: Exception) {
            Result.retry()
        }
    }
}
