package com.claudecode.countdown.domain

import com.claudecode.countdown.data.db.DisplayMode
import com.claudecode.countdown.data.db.Task
import com.claudecode.countdown.data.db.TaskList
import com.claudecode.countdown.data.db.TaskStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId

class SmartListsTest {

    private val zone = ZoneId.of("Europe/Moscow")
    private val today = LocalDate.of(2026, 9, 28)
    private val now = timedDue(today, LocalTime.of(12, 0), zone).at

    private fun task(title: String, day: LocalDate?, time: LocalTime? = null, done: Boolean = false, list: String = TaskList.INBOX_ID): Task {
        val due = day?.let { if (time == null) allDayDue(it, zone) else timedDue(it, time, zone) }
        return Task(
            title = title,
            listId = list,
            dueAt = due?.at,
            isAllDay = due?.isAllDay ?: false,
            timeZone = due?.timeZone,
            status = if (done) TaskStatus.DONE else TaskStatus.OPEN,
        )
    }

    private fun match(filter: TaskFilter, t: Task) = matches(filter, t, emptySet(), today, zone)

    @Test
    fun todayIncludesOverdueButNotFuture() {
        assertTrue(match(TaskFilter.Today, task("a", today)))
        assertTrue(match(TaskFilter.Today, task("overdue", today.minusDays(3))))
        assertFalse(match(TaskFilter.Today, task("done overdue", today.minusDays(3), done = true)))
        assertFalse(match(TaskFilter.Today, task("tomorrow", today.plusDays(1))))
        assertFalse(match(TaskFilter.Today, task("no date", null)))
    }

    @Test
    fun weekCoversSevenDays() {
        assertTrue(match(TaskFilter.Next7Days, task("d6", today.plusDays(6))))
        assertFalse(match(TaskFilter.Next7Days, task("d7", today.plusDays(7))))
        assertTrue(match(TaskFilter.Tomorrow, task("t", today.plusDays(1))))
    }

    @Test
    fun listAndTagFilters() {
        val t = task("x", null, list = "work")
        assertTrue(match(TaskFilter.ListFilter("work"), t))
        assertFalse(match(TaskFilter.Inbox, t))
        assertTrue(matches(TaskFilter.TagFilter("tag1"), t, setOf("tag1"), today, zone))
    }

    @Test
    fun countdownsShowOnlyInTheirOwnList() {
        val event = task("Отпуск", today).copy(displayMode = DisplayMode.COUNTDOWN)
        assertTrue(match(TaskFilter.Countdowns, event))
        for (f in listOf(TaskFilter.Inbox, TaskFilter.Today, TaskFilter.All, TaskFilter.Next7Days, TaskFilter.Completed)) {
            assertFalse(f.key, match(f, event))
        }
        assertFalse(match(TaskFilter.Countdowns, task("обычная", today)))
    }

    @Test
    fun timedTaskEarlierTodayIsOverdue() {
        assertTrue(task("morning", today, LocalTime.of(9, 0)).isOverdue(now, today, zone))
        assertFalse(task("evening", today, LocalTime.of(18, 0)).isOverdue(now, today, zone))
        assertFalse(task("all day", today).isOverdue(now, today, zone))
    }

    @Test
    fun groupsAreOrderedAndDoneGoesLast() {
        val tasks = listOf(
            task("later", today.plusDays(30)),
            task("none", null),
            task("done", today, done = true),
            task("wed", today.plusDays(2)),
            task("tomorrow", today.plusDays(1)),
            task("today", today),
            task("overdue", today.minusDays(1)),
        )
        val groups = groupTasks(TaskFilter.All, tasks, now, today, zone)
        assertEquals(
            listOf(GroupKind.OVERDUE, GroupKind.TODAY, GroupKind.TOMORROW, GroupKind.DAY, GroupKind.LATER, GroupKind.NO_DATE, GroupKind.DONE),
            groups.map { it.kind },
        )
    }

    @Test
    fun higherPrioritySortsFirstWithinDay() {
        val low = task("low", today).copy(priority = 1)
        val high = task("high", today).copy(priority = 3)
        val groups = groupTasks(TaskFilter.All, listOf(low, high), now, today, zone)
        assertEquals(listOf("high", "low"), groups.single().tasks.map { it.title })
    }

    @Test
    fun sortByPriorityGroupsHighestFirstAndKeepsDoneLast() {
        val tasks = listOf(
            task("none", today),
            task("low", today).copy(priority = 1),
            task("high later", today.plusDays(3)).copy(priority = 3),
            task("high overdue", today.minusDays(2)).copy(priority = 3),
            task("done", today, done = true).copy(priority = 3),
        )
        val groups = groupTasks(TaskFilter.All, tasks, now, today, zone, TaskSort.PRIORITY)
        assertEquals(listOf(3, 1, 0, null), groups.map { it.priority })
        assertEquals(GroupKind.DONE, groups.last().kind)
        // Within a priority, earlier dates come first.
        assertEquals(listOf("high overdue", "high later"), groups.first().tasks.map { it.title })
        assertEquals(groups.size, groups.map { it.key }.toSet().size)
    }

    @Test
    fun sortByTitleIsAlphabeticalIgnoringCase() {
        val tasks = listOf(task("яблоко", today), task("Арбуз", null), task("банан", today.minusDays(1)))
        val groups = groupTasks(TaskFilter.All, tasks, now, today, zone, TaskSort.TITLE)
        assertEquals(listOf("Арбуз", "банан", "яблоко"), groups.single().tasks.map { it.title })
    }

    @Test
    fun sortByCreationPutsNewestFirst() {
        val old = task("old", today).copy(createdAt = 1_000)
        val new = task("new", null).copy(createdAt = 2_000)
        val groups = groupTasks(TaskFilter.All, listOf(old, new), now, today, zone, TaskSort.CREATED)
        assertEquals(listOf("new", "old"), groups.single().tasks.map { it.title })
    }

    @Test
    fun parseRoundTrips() {
        for (f in TaskFilter.SMART + TaskFilter.ListFilter("abc") + TaskFilter.TagFilter("t")) {
            assertEquals(f, TaskFilter.parse(f.key))
        }
    }

    @Test
    fun aTaskOverMidnightBelongsToTheDayItStarts() {
        val night = task("Смена", today.plusDays(1), LocalTime.of(1, 0)).copy(startAt = timedDue(today, LocalTime.of(23, 0), zone).at)
        assertTrue(match(TaskFilter.Today, night))
        assertFalse(match(TaskFilter.Tomorrow, night))
        // After midnight it still goes on; once over, it is late.
        val tomorrow = today.plusDays(1)
        assertFalse(night.isOverdue(timedDue(tomorrow, LocalTime.of(0, 30), zone).at, tomorrow, zone))
        assertTrue(night.isOverdue(timedDue(tomorrow, LocalTime.of(1, 30), zone).at, tomorrow, zone))
    }

    @Test
    fun tasksOfADeletedListShowInTheInbox() {
        val shown = listOf(task("a", null, list = "gone"), task("b", null, list = "work")).withHome(setOf("work"))
        assertEquals(listOf(TaskList.INBOX_ID, "work"), shown.map { it.listId })
    }
}
