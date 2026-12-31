package com.chuckvlix.kaizenflow

import android.app.Application
import com.chuckvlix.kaizenflow.data.KaizenRepository
import com.chuckvlix.kaizenflow.data.KaizenRuntime
import com.chuckvlix.kaizenflow.data.SharedStrings

class KaizenApplication : Application() {
    lateinit var strings: SharedStrings
        private set

    val configError: String?
        get() = KaizenRuntime.configMissingMessage()

    val repository: KaizenRepository? by lazy {
        val runtime = KaizenRuntime.getOrNull(this) ?: return@lazy null
        KaizenRepository(this, runtime)
    }

    override fun onCreate() {
        super.onCreate()
        strings = SharedStrings.fromAssets(assets)
    }
}
