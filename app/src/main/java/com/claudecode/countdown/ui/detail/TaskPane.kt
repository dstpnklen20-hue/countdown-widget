package com.claudecode.countdown.ui.detail

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.claudecode.countdown.container

/** Screens at least this wide open a task beside its list (B7), like TickTick on a tablet. */
const val TASK_PANE_MIN_WIDTH_DP = 1100

/**
 * A task opened to the right of the list on a tablet, so the list stays in view. [onEvent] gets
 * the id of a task turned into an event: events have their own editor.
 */
@Composable
fun TaskPane(id: String, onClose: () -> Unit, onOpen: (String) -> Unit, onEvent: (String) -> Unit) {
    val container = LocalContext.current.container
    val vm: TaskDetailViewModel = viewModel(key = "pane:$id") {
        TaskDetailViewModel(id, container.tasks, container.appScope, container.undo)
    }
    val task by vm.task.collectAsStateWithLifecycle()
    LaunchedEffect(task?.isEvent, task?.deleted) {
        when {
            task?.isEvent == true -> onEvent(id)
            task?.deleted == true -> onClose()
        }
    }
    Surface(Modifier.width(400.dp).fillMaxHeight(), color = MaterialTheme.colorScheme.background) {
        Row {
            VerticalDivider()
            TaskDetailScreen(vm = vm, onBack = onClose, onOpenTask = onOpen, inPane = true)
        }
    }
}
