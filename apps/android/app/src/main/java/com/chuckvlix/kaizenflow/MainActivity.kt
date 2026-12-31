package com.chuckvlix.kaizenflow

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.ViewModelProvider
import com.chuckvlix.kaizenflow.ui.KaizenApp
import com.chuckvlix.kaizenflow.ui.KaizenViewModel

class MainActivity : ComponentActivity() {
    private lateinit var viewModel: KaizenViewModel

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        val app = application as KaizenApplication
        viewModel = ViewModelProvider(
            this,
            KaizenViewModel.Factory(app),
        )[KaizenViewModel::class.java]

        lifecycle.addObserver(
            LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_RESUME) {
                    viewModel.onForeground()
                }
            },
        )

        setContent {
            KaizenApp(viewModel = viewModel, strings = app.strings)
        }
    }
}
