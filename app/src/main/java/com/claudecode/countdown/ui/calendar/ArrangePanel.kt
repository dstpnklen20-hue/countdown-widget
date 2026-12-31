package com.claudecode.countdown.ui.calendar

import android.content.ClipData
import android.content.ClipDescription
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.draganddrop.dragAndDropSource
import androidx.compose.foundation.draganddrop.dragAndDropTarget
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.outlined.FilterList
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draganddrop.DragAndDropEvent
import androidx.compose.ui.draganddrop.DragAndDropTarget
import androidx.compose.ui.draganddrop.DragAndDropTransferData
import androidx.compose.ui.draganddrop.toAndroidDragEvent
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.claudecode.countdown.data.db.Task
import com.claudecode.countdown.data.db.TaskList
import com.claudecode.countdown.domain.ArrangeBy
import com.claudecode.countdown.domain.ArrangeGroup
import java.time.LocalDate
import com.claudecode.countdown.ui.PriorityCheckbox

/** Label of the clip a task dragged out of the panel carries. */
private const val TASK_CLIP_LABEL = "tiktak-task"
/** The same for a task picked up in the all-day strip: the panel takes these back. */
private const val PLANNED_CLIP_LABEL = "tiktak-task-planned"

private fun DragAndDropEvent.label(): CharSequence? = toAndroidDragEvent().clipDescription?.label

/** Whether a drag carries a task of ours (the time grid and the all-day strip accept such drops). */
internal fun DragAndDropEvent.carriesTask(): Boolean = label().let { it == TASK_CLIP_LABEL || it == PLANNED_CLIP_LABEL }

/** The id of the dragged task. */
internal fun DragAndDropEvent.taskId(): String? =
    toAndroidDragEvent().clipData?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text?.toString()

/** The day of the dragged occurrence, when it was picked up in the calendar. */
internal fun DragAndDropEvent.occurrence(): LocalDate? =
    toAndroidDragEvent().clipData?.takeIf { it.itemCount > 1 }?.getItemAt(1)?.text?.let { runCatching { LocalDate.parse(it) }.getOrNull() }

/** A tap opens, a long press picks the task up; [occurrence] is the day it already has in the calendar. */
@OptIn(ExperimentalFoundationApi::class)
internal fun Modifier.taskDragSource(id: String, occurrence: LocalDate?, onTap: () -> Unit): Modifier = dragAndDropSource {
    detectTapGestures(
        onTap = { onTap() },
        onLongPress = {
            val label = if (occurrence != null) PLANNED_CLIP_LABEL else TASK_CLIP_LABEL
            val clip = ClipData(label, arrayOf(ClipDescription.MIMETYPE_TEXT_PLAIN), ClipData.Item(id))
            if (occurrence != null) clip.addItem(ClipData.Item(occurrence.toString()))
            startTransfer(DragAndDropTransferData(clip))
        },
    )
}

/** What the panel can ask for. */
internal class ArrangeActions(
    val onBy: (ArrangeBy) -> Unit,
    val onListShown: (id: String, shown: Boolean) -> Unit,
    val onFold: (key: String, folded: Boolean) -> Unit,
    val onOpen: (String) -> Unit,
    val onToggleDone: (Task) -> Unit,
    /** A task of the calendar was dropped here: it loses its date. */
    val onUnplan: (String) -> Unit,
    val onClose: () -> Unit,
)

/**
 * Tasks waiting for a day, beside (tablet) or under (phone) the time grid, as TickTick's "Arrange
 * tasks": in groups by list, tag or priority. A long press picks one up; dropped on the grid it
 * gets that time, on the all-day strip that day. A task dropped here from the calendar loses its date.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun ArrangePanel(
    by: ArrangeBy,
    groups: List<ArrangeGroup>,
    lists: List<TaskList>,
    hiddenLists: Set<String>,
    folded: Set<String>,
    /** A block of the time grid is held over the panel. */
    hovered: Boolean,
    actions: ArrangeActions,
    bottomPadding: Dp,
    modifier: Modifier = Modifier,
) {
    val scheme = MaterialTheme.colorScheme
    var over by remember { mutableStateOf(false) }
    var filter by remember { mutableStateOf(false) }
    val unplan by rememberUpdatedState(actions.onUnplan)
    val target = remember {
        object : DragAndDropTarget {
            override fun onEntered(event: DragAndDropEvent) { over = true }
            override fun onExited(event: DragAndDropEvent) { over = false }
            override fun onEnded(event: DragAndDropEvent) { over = false }
            override fun onDrop(event: DragAndDropEvent): Boolean {
                over = false
                unplan(event.taskId() ?: return false)
                return true
            }
        }
    }
    val lit = over || hovered
    Column(
        modifier
            .background(if (lit) scheme.primaryContainer else scheme.surfaceContainerLow)
            .then(if (lit) Modifier.border(2.dp, scheme.primary) else Modifier)
            .dragAndDropTarget(shouldStartDragAndDrop = { it.label() == PLANNED_CLIP_LABEL }, target = target),
    ) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                if (lit) "Убрать дату" else "Распланировать",
                style = MaterialTheme.typography.titleMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Box {
                IconButton(onClick = { filter = true }) {
                    Icon(Icons.Outlined.FilterList, "Какие списки показывать", tint = if (lists.any { it.id in hiddenLists }) scheme.primary else scheme.onSurfaceVariant)
                }
                DropdownMenu(expanded = filter, onDismissRequest = { filter = false }) {
                    for (l in lists) {
                        val shown = l.id !in hiddenLists
                        DropdownMenuItem(
                            text = { Text(if (l.isInbox) "Входящие" else l.name, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                            leadingIcon = { Checkbox(checked = shown, onCheckedChange = null) },
                            onClick = { actions.onListShown(l.id, !shown) },
                        )
                    }
                }
            }
            IconButton(onClick = actions.onClose) { Icon(Icons.Filled.Close, "Закрыть панель", tint = scheme.onSurfaceVariant) }
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp).clip(RoundedCornerShape(50)).background(scheme.surfaceContainerHighest).padding(3.dp)) {
            for (b in ArrangeBy.entries) {
                val on = b == by
                Box(
                    Modifier.weight(1f).clip(RoundedCornerShape(50)).background(if (on) scheme.primary else Color.Transparent).clickable { actions.onBy(b) }.padding(vertical = 7.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(b.label, style = MaterialTheme.typography.labelLarge, color = if (on) scheme.onPrimary else scheme.onSurfaceVariant, maxLines = 1)
                }
            }
        }
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 6.dp, bottom = bottomPadding)) {
            if (groups.isEmpty()) item {
                Text("Задач без даты нет", style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant, modifier = Modifier.padding(4.dp, 12.dp))
            }
            for (g in groups) {
                val shut = g.key in folded
                item(key = g.key) { GroupHead(g, shut) { actions.onFold(g.key, !shut) } }
                // A task may be under several tags: the group is part of its key.
                if (!shut) items(g.tasks, key = { "${g.key}/${it.id}" }) { ArrangeRow(it, actions) }
            }
        }
    }
}

@Composable
private fun GroupHead(g: ArrangeGroup, folded: Boolean, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth().padding(top = 6.dp).clip(RoundedCornerShape(8.dp)).clickable(onClick = onClick).padding(horizontal = 4.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (g.icon != null) Text(g.icon + " ", style = MaterialTheme.typography.titleSmall)
        else if (g.color != null) Box(Modifier.padding(end = 8.dp).size(10.dp).clip(RoundedCornerShape(3.dp)).background(Color(g.color)))
        Text(g.title, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        Text("${g.tasks.size}", style = MaterialTheme.typography.labelMedium, color = scheme.onSurfaceVariant)
        Icon(Icons.Filled.KeyboardArrowDown, if (folded) "Развернуть" else "Свернуть", Modifier.size(20.dp).rotate(if (folded) -90f else 0f), tint = scheme.onSurfaceVariant)
    }
}

/** A task as a bar in its colour, like the blocks of the calendar it is dragged to. */
@Composable
private fun ArrangeRow(task: Task, actions: ArrangeActions) {
    val color = entryColor(task)
    Row(
        Modifier
            .fillMaxWidth()
            .padding(bottom = 3.dp)
            .taskDragSource(task.id, occurrence = null) { actions.onOpen(task.id) }
            .clip(RoundedCornerShape(6.dp))
            .background(MaterialTheme.colorScheme.surface)
            .background(color.copy(alpha = 0.28f))
            .drawBehind { drawRect(color, size = Size(3.dp.toPx(), size.height)) }
            .heightIn(min = 32.dp)
            .padding(start = 4.dp, end = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        PriorityCheckbox(task.isDone, task.priority, { actions.onToggleDone(task) }, small = true, modifier = Modifier.size(30.dp))
        Text(
            task.title.ifBlank { "(без названия)" },
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}
