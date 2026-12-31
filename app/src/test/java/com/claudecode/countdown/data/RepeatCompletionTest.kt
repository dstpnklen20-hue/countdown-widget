package com.claudecode.countdown.data

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.claudecode.countdown.data.db.AppDatabase
import com.claudecode.countdown.data.db.DisplayMode
import com.claudecode.countdown.data.db.ReminderKind
import com.claudecode.countdown.data.db.Task
import com.claudecode.countdown.data.db.TaskStatus
import com.claudecode.countdown.domain.SeriesScope
import com.claudecode.countdown.domain.TaskFilter
import com.claudecode.countdown.domain.allDayDue
import com.claudecode.countdown.domain.localDateOf
import com.claudecode.countdown.domain.nextOccurrence
import com.claudecode.countdown.domain.dueDay
import com.claudecode.countdown.domain.timedDue
import com.claudecode.countdown.domain.today
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.time.LocalTime

@RunWith(RobolectricTestRunner::class)
class RepeatCompletionTest {

    private val context: Context = ApplicationProvider.getApplicationContext()
    private val db = AppDatabase.build(context, inMemory = true)
    private val repo = TaskRepository(db) {}

    @After
    fun close() = db.close()

    @Test
    fun completingRepeatingTaskAdvancesItAndKeepsHistory() = runBlocking {
        val due = allDayDue(today())
        val task = repo.create(Task(title = "Зарядка", dueAt = due.at, isAllDay = true, timeZone = due.timeZone, repeatRule = "FREQ=DAILY;COUNT=2"))
        repo.addChecklistItem(task.id, "Отжимания")
        val item = repo.observeChecklist(task.id).first().single()
        repo.updateChecklistItem(item.copy(checked = true))

        repo.setDone(repo.get(task.id)!!, true)

        val moved = repo.get(task.id)!!
        assertEquals(TaskStatus.OPEN, moved.status)
        assertEquals(allDayDue(today().plusDays(1)).at, moved.dueAt)
        assertEquals("FREQ=DAILY;COUNT=1", moved.repeatRule)
        assertFalse(repo.observeChecklist(task.id).first().single().checked)

        val all = repo.observeTopLevel().first()
        val history = all.single { it.id != task.id }
        assertEquals(TaskStatus.DONE, history.status)
        assertNull(history.repeatRule)

        // Last occurrence of the series: completes for real.
        repo.setDone(moved, true)
        assertEquals(TaskStatus.DONE, repo.get(task.id)!!.status)
    }

    @Test
    fun movingOneRepeatOfATaskKeepsItsPartsAndCanBeUndone() = runBlocking {
        val day = today().plusDays(1)
        fun at(hour: Int) = timedDue(day, LocalTime.of(hour, 0)).at
        val task = repo.create(Task(title = "Зарядка", startAt = at(9), dueAt = at(10), repeatRule = "FREQ=DAILY"), listOf("спорт"))
        repo.addReminder(task.id, 5)
        repo.addChecklistItem(task.id, "Отжимания")
        repo.updateChecklistItem(repo.observeChecklist(task.id).first().single().copy(checked = true))
        repo.create(Task(title = "Коврик", parentId = task.id))
        val master = repo.get(task.id)!!

        val undo = repo.moveOccurrence(master, day, master.copy(startAt = at(11), dueAt = at(12)), SeriesScope.ONE)

        val series = repo.get(task.id)!!
        assertEquals(day.plusDays(1), series.dueDay())
        assertEquals("FREQ=DAILY", series.repeatRule)
        assertFalse(repo.observeChecklist(task.id).first().single().checked)
        val moved = repo.observeTopLevel().first().single { it.id != task.id }
        assertEquals(at(12), moved.dueAt)
        assertNull(moved.repeatRule)
        assertEquals(listOf(5), repo.remindersOf(moved.id).map { it.offsetMinutes })
        assertEquals(true, repo.observeChecklist(moved.id).first().single().checked)
        assertEquals("Коврик", repo.observeSubtasks(moved.id).first().single().title)
        assertEquals(1, repo.observeTaskTags().first().count { it.taskId == moved.id })

        undo()

        assertEquals(listOf(task.id), repo.observeTopLevel().first().map { it.id })
        assertEquals(at(10), repo.get(task.id)!!.dueAt)
        assertEquals(true, repo.observeChecklist(task.id).first().single().checked)
    }

    @Test
    fun repeatGoesOnWithOpenSubtasksAndItsDoneCopyKeepsTagsAndTicks() = runBlocking {
        val due = allDayDue(today())
        val task = repo.create(Task(title = "Уборка", dueAt = due.at, isAllDay = true, timeZone = due.timeZone, repeatRule = "FREQ=DAILY"), listOf("дом"))
        repo.addChecklistItem(task.id, "Пыль")
        repo.updateChecklistItem(repo.observeChecklist(task.id).first().single().copy(checked = true))
        val sub = repo.create(Task(title = "кухня", parentId = task.id))
        repo.setDone(sub, true)
        repo.setDone(repo.get(task.id)!!, true)

        assertFalse(repo.get(sub.id)!!.isDone)
        // The same id as the site and other phones give this occurrence.
        val copyId = java.util.UUID.nameUUIDFromBytes("done:${task.id}:${due.at}".toByteArray()).toString()
        assertEquals(TaskStatus.DONE, repo.get(copyId)!!.status)
        assertEquals(true, repo.observeChecklist(copyId).first().single().checked)
        assertEquals(listOf("дом"), db.tagDao().tagNamesFor(copyId))
    }

    @Test
    fun quickAddKeepsRangesAndWhatItDoesNotKnow() = runBlocking {
        val inbox = com.claudecode.countdown.domain.TaskFilter.Inbox
        val tomorrow = today().plusDays(1)
        suspend fun add(text: String) = repo.quickAdd(text, inbox, null, 0)
        val meeting = add("завтра с 15 до 17 совещание")
        assertEquals(listOf(timedDue(tomorrow, LocalTime.of(15, 0)).at, timedDue(tomorrow, LocalTime.of(17, 0)).at), listOf(meeting.startAt, meeting.dueAt))
        assertEquals("Варить яйца 10 минут", add("Варить яйца 10 минут").title)
        assertEquals("врач ~Нет", add("врач ~Нет").title)
        // A list deleted meanwhile: the task goes to the Inbox, not into a list nobody sees.
        val list = repo.createList("Дача", null, null)
        repo.deleteList(list)
        assertEquals("inbox", repo.quickAdd("Чемодан", com.claudecode.countdown.domain.TaskFilter.ListFilter(list.id), null, 0).listId)
    }

    @Test
    fun aCopyHasTheSubtasksAndAnUndoneMoveLeavesNothingInTheTrash() = runBlocking {
        val due = allDayDue(today())
        val task = repo.create(Task(title = "Поездка", dueAt = due.at, isAllDay = true, timeZone = due.timeZone, repeatRule = "FREQ=DAILY"))
        repo.create(Task(title = "Билеты", parentId = task.id))
        val copy = repo.duplicate(task)
        assertEquals(listOf("Билеты"), repo.observeSubtasks(copy.id).first().map { it.title })
        val undo = repo.moveOccurrence(repo.get(task.id)!!, today(), task.copy(dueAt = allDayDue(today().plusDays(3)).at), SeriesScope.ONE)
        undo()
        assertEquals(emptyList<Task>(), repo.observeTrash().first())
    }

    @Test
    fun datedSubtasksMoveWithTheSeries() = runBlocking {
        val due = allDayDue(today())
        val task = repo.create(Task(title = "Уборка", dueAt = due.at, isAllDay = true, repeatRule = "FREQ=WEEKLY"))
        val sub = repo.create(Task(title = "Окна", parentId = task.id, dueAt = due.at, isAllDay = true, status = TaskStatus.DONE, completedAt = 1))
        repo.setDone(repo.get(task.id)!!, true)
        val moved = repo.get(sub.id)!!
        assertEquals(TaskStatus.OPEN to today().plusDays(7), moved.status to moved.dueDay())
    }

    @Test
    fun nightShiftsStayOnTheirWeekdayAndCountdownsRunToTheStart() = runBlocking {
        val shift = repo.quickAdd("каждый понедельник с 23 до 1 дежурство", TaskFilter.Inbox, null, 0)
        val next = shift.nextOccurrence(shift.dueAt!!)!!
        for (t in listOf(shift, next)) assertEquals(java.time.DayOfWeek.MONDAY, localDateOf(t.startAt!!).dayOfWeek)
        val concert = repo.quickAdd("Концерт завтра с 19 до 22", TaskFilter.Countdowns, null, 0)
        assertEquals(null to timedDue(today().plusDays(1), LocalTime.of(19, 0)).at, concert.startAt to concert.dueAt)
    }

    @Test
    fun aFileOfOnesOwnImportedBackChangesNothing() = runBlocking {
        val due = allDayDue(today())
        val at = timedDue(today(), LocalTime.of(10, 0)).at
        val ids = listOf(
            repo.create(Task(title = "Отчёт", priority = 3, color = 7, listId = "work", dueAt = due.at, isAllDay = true)).id,
            repo.create(Task(title = "Сдано", status = TaskStatus.DONE, completedAt = 5, dueAt = due.at, isAllDay = true)).id,
            repo.create(Task(title = "Отпуск", displayMode = DisplayMode.COUNTDOWN, dueAt = at)).id,
            repo.saveEvent(Task(title = "Врач", isEvent = true, startAt = at, dueAt = at, calendarId = "c"), listOf(TaskRepository.ReminderSpec(5, kind = ReminderKind.ALARM))),
        )
        val before = ids.map { repo.get(it)!! }
        val file = Ics.export(repo, before)
        Ics.import(repo, file, null)
        assertEquals(before, ids.map { repo.get(it)!! })
        assertEquals(listOf(ReminderKind.ALARM), repo.remindersOf(ids[3]).map { it.kind })

        Ics.import(repo, file.replace("SUMMARY:Отчёт", "SUMMARY:Отчёт за год"), null)
        assertEquals(before[0].copy(title = "Отчёт за год"), repo.get(ids[0])!!.copy(updatedAt = before[0].updatedAt))

        // A countdown moved since comes back to its moment, not to half an hour after it.
        repo.update(repo.get(ids[2])!!.copy(dueAt = at + 86_400_000L))
        Ics.import(repo, file, null)
        assertEquals(null to at, repo.get(ids[2])!!.let { it.startAt to it.dueAt })
    }
}
