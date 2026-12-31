package com.claudecode.countdown.data

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.claudecode.countdown.data.db.AppDatabase
import com.claudecode.countdown.data.db.Task
import com.claudecode.countdown.data.db.TaskStatus
import com.claudecode.countdown.domain.SeriesScope
import com.claudecode.countdown.domain.allDayDue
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
}
