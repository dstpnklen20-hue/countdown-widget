package com.claudecode.countdown.ui.detail

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.claudecode.countdown.data.TaskRepository
import com.claudecode.countdown.data.db.ChecklistItem
import com.claudecode.countdown.data.db.DisplayMode
import com.claudecode.countdown.data.db.Task
import com.claudecode.countdown.data.db.RepeatFrom
import com.claudecode.countdown.data.db.Reminder
import com.claudecode.countdown.domain.Due
import com.claudecode.countdown.domain.allDayDue
import com.claudecode.countdown.domain.dueDay
import com.claudecode.countdown.domain.durationMinutes
import com.claudecode.countdown.domain.localDateOf
import com.claudecode.countdown.domain.movedRule
import com.claudecode.countdown.domain.skippedDays
import com.claudecode.countdown.domain.toExDates
import com.claudecode.countdown.domain.today
import com.claudecode.countdown.ui.EventTime
import com.claudecode.countdown.ui.UndoBus
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import com.claudecode.tiktak.core.RepeatRule
import java.time.temporal.ChronoUnit

class TaskDetailViewModel(
    private val taskId: String,
    private val repo: TaskRepository,
    private val appScope: CoroutineScope,
    private val undo: UndoBus,
) : ViewModel() {

    val task: StateFlow<Task?> = repo.observeTask(taskId).stateIn(viewModelScope, SharingStarted.Eagerly, null)
    val checklist = repo.observeChecklist(taskId).stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())
    val subtasks = repo.observeSubtasks(taskId).stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())
    val tagNames: StateFlow<List<String>> = repo.observeTaskTags()
        .map { links -> links.filter { it.taskId == taskId }.map { it.name } }
        .stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())
    val allTags = repo.observeTags().stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())
    val lists = repo.observeLists().stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())

    // Text is edited locally and saved with a short debounce so typing never fights DB emissions.
    var title by mutableStateOf("")
        private set
    var content by mutableStateOf("")
        private set
    var loaded by mutableStateOf(false)
        private set
    private var textDirty = false
    private var saveJob: Job? = null

    init {
        viewModelScope.launch {
            val initial = repo.get(taskId)
            if (initial != null) {
                title = initial.title
                content = initial.content
            }
            loaded = true
        }
    }

    fun onTitleChange(value: String) {
        title = value
        scheduleTextSave()
    }

    fun onContentChange(value: String) {
        content = value
        scheduleTextSave()
    }

    private fun scheduleTextSave() {
        textDirty = true
        saveJob?.cancel()
        saveJob = viewModelScope.launch {
            delay(500)
            mutate { it }
        }
    }

    /** Applies [change] to the freshest stored task together with the current text drafts. */
    private fun mutate(change: (Task) -> Task) = viewModelScope.launch { mutateNow(change) }

    private suspend fun mutateNow(change: (Task) -> Task) {
        val current = repo.get(taskId) ?: return
        val withText = if (textDirty) current.copy(title = title, content = content) else current
        textDirty = false
        val updated = change(withText)
        if (updated != current) repo.update(updated)
    }

    fun toggleDone() = viewModelScope.launch {
        mutateNow { it }
        repo.get(taskId)?.let { repo.setDone(it, !it.isDone) }
    }

    /**
     * A new date and time; a task that lasts a while starts then and keeps its length. Without a date
     * there is nothing to repeat from: the repeat goes too. "Every Monday" put on a Wednesday goes on on
     * Wednesdays; a rule with several weekdays stays as it is. Port: setDue in web/src/data/actions.ts.
     */
    fun setDue(due: Due?) = viewModelScope.launch {
        mutateNow {
            val length = it.durationMinutes
            val next = if (due != null && !due.isAllDay && length != null) {
                it.copy(startAt = due.at, dueAt = due.at + length * 60_000L, isAllDay = false, timeZone = due.timeZone)
            } else {
                // A start left from before (an event made a task) would stretch the task over days.
                it.copy(startAt = null, dueAt = due?.at, isAllDay = due?.isAllDay ?: false, timeZone = due?.timeZone)
            }
            val from = it.dueDay()
            val to = next.dueDay()
            when {
                due == null -> next.copy(repeatRule = null, exDates = null)
                next.repeatRule == null || from == null || to == null -> next
                else -> {
                    // The rule counts the days a task ends on: a night shift moved to the daytime keeps its weekdays.
                    val several = (RepeatRule.parse(next.repeatRule)?.byDay?.size ?: 0) > 1
                    val starts = ChronoUnit.DAYS.between(localDateOf(it.startAt ?: it.dueAt!!), localDateOf(next.startAt ?: next.dueAt!!))
                    val days = ChronoUnit.DAYS.between(from, to) - if (several) starts else 0
                    if (days == 0L) next else next.copy(repeatRule = movedRule(next.repeatRule, days, to), exDates = it.skippedDays().map { d -> d.plusDays(days) }.toSet().toExDates())
                }
            }
        }
        // Like TickTick: giving a task a time switches on an "at time" reminder by default.
        if (due != null && !due.isAllDay && reminders.value.isEmpty()) repo.addReminder(taskId, 0)
    }

    val reminders = repo.observeReminders(taskId).stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())

    fun addReminder(offsetMinutes: Int) = viewModelScope.launch { repo.addReminder(taskId, offsetMinutes) }
    fun deleteReminder(reminder: Reminder) = viewModelScope.launch { repo.deleteReminder(reminder) }

    fun setRepeat(rule: String?, from: RepeatFrom) = mutate {
        val withDate = if (rule != null && it.dueAt == null) {
            val due = allDayDue(today())
            it.copy(dueAt = due.at, isAllDay = true, timeZone = due.timeZone)
        } else it
        withDate.copy(repeatRule = rule, repeatFrom = from)
    }

    fun setPriority(priority: Int) = mutate { it.copy(priority = priority) }

    fun setColor(color: Int?) = mutate { it.copy(color = color) }

    fun setList(listId: String) = mutate { it.copy(listId = listId, sectionId = null) }

    fun setEventTime(time: EventTime) = mutate { time.applyTo(it) }

    /** How long a task with a time lasts (null: just a moment); its start stays where it is. */
    fun setDuration(minutes: Int?) = mutate {
        val due = it.dueAt
        if (due == null || it.isAllDay) return@mutate it
        val start = if (it.durationMinutes != null) it.startAt!! else due
        if (minutes == null) it.copy(startAt = null, dueAt = start)
        else it.copy(startAt = start, dueAt = start + minutes * 60_000L)
    }

    /**
     * Turns a task into an event or back. A task with a time but no start becomes an hour from that
     * time; an event keeps its start, which a task shows as its block in the calendar.
     */
    fun setEvent(enabled: Boolean) = mutate {
        when {
            !enabled -> it.copy(isEvent = false)
            it.dueAt == null -> EventTime.at(today(), null).applyTo(it.copy(isEvent = true))
            it.startAt == null && !it.isAllDay -> it.copy(isEvent = true, startAt = it.dueAt, dueAt = it.dueAt + 3_600_000L)
            else -> it.copy(isEvent = true)
        }
    }

    fun setCountdown(enabled: Boolean) = mutate {
        it.copy(displayMode = if (enabled) DisplayMode.COUNTDOWN else DisplayMode.NORMAL)
    }

    fun addChecklistItem(text: String) = viewModelScope.launch { repo.addChecklistItem(taskId, text) }
    fun toggleChecklistItem(item: ChecklistItem) = viewModelScope.launch { repo.updateChecklistItem(item.copy(checked = !item.checked)) }
    fun renameChecklistItem(item: ChecklistItem, text: String) = viewModelScope.launch { repo.updateChecklistItem(item.copy(title = text)) }
    fun deleteChecklistItem(item: ChecklistItem) = viewModelScope.launch { repo.deleteChecklistItem(item) }

    /** The stored task with this id: a subtask shows which task it belongs to. */
    suspend fun taskOf(id: String) = repo.get(id)

    fun addSubtask(text: String) = viewModelScope.launch {
        val parent = repo.get(taskId) ?: return@launch
        repo.create(Task(title = text, listId = parent.listId, parentId = taskId))
    }

    fun toggleSubtask(sub: Task) = viewModelScope.launch { repo.setDone(sub, !sub.isDone) }

    fun addTag(name: String) = viewModelScope.launch {
        val clean = name.trim().removePrefix("#").trim()
        if (clean.isNotEmpty()) repo.setTags(taskId, tagNames.value + clean)
    }

    fun removeTag(name: String) = viewModelScope.launch { repo.setTags(taskId, tagNames.value - name) }

    fun delete(onDone: () -> Unit) = viewModelScope.launch {
        saveJob?.cancel()
        // Keep what was typed so that undo brings the task back exactly as it was.
        mutateNow { it }
        val at = repo.delete(taskId)
        undo.offer("Задача удалена") { repo.restore(taskId, at) }
        onDone()
    }

    override fun onCleared() {
        if (textDirty) {
            saveJob?.cancel()
            appScope.launch { mutateNow { it } }
        }
    }
}
