package com.claudecode.countdown.domain

import com.claudecode.countdown.data.db.DisplayMode
import com.claudecode.countdown.data.db.Tag
import com.claudecode.countdown.data.db.Task
import com.claudecode.countdown.data.db.TaskList
import com.claudecode.countdown.data.db.TaskStatus
import org.junit.Assert.assertEquals
import org.junit.Test

class ArrangeTest {

    private val lists = listOf(
        TaskList(id = "work", name = "💼 Работа", sortOrder = 1),
        TaskList(id = "home", name = "Дом", sortOrder = 2),
        TaskList(id = TaskList.INBOX_ID, name = "Inbox", isInbox = true, sortOrder = 9),
    )
    private val tags = listOf(Tag(id = "b", name = "звонки", sortOrder = 2), Tag(id = "a", name = "срочное", sortOrder = 1), Tag(id = "c", name = "пустой", sortOrder = 3))
    private val links = mapOf("report" to listOf("a", "b"), "call" to listOf("b"), "lost" to listOf("deleted-tag"))

    private val tasks = listOf(
        Task(id = "report", title = "report", listId = "work", priority = 3, sortOrder = 2),
        Task(id = "call", title = "call", listId = "work", sortOrder = 1),
        Task(id = "idea", title = "idea"),
        Task(id = "lost", title = "lost", listId = "home", priority = 1),
        // Not to be planned: has a day, done, an event, a countdown, a subtask.
        Task(id = "dated", title = "dated", dueAt = 1, isAllDay = true),
        Task(id = "done", title = "done", status = TaskStatus.DONE),
        Task(id = "event", title = "event", isEvent = true),
        Task(id = "countdown", title = "countdown", displayMode = DisplayMode.COUNTDOWN),
        Task(id = "sub", title = "sub", parentId = "report"),
    )

    private fun groups(by: ArrangeBy, hidden: Set<String> = emptySet()) =
        arrangeGroups(tasks, lists, tags, { links[it.id].orEmpty() }, by, hidden) { "P$it" }
            .map { g -> g.title to g.tasks.map { it.id } }

    @Test
    fun byList_inboxFirst_iconApartFromTheName() {
        assertEquals(listOf("Входящие" to listOf("idea"), "Работа" to listOf("call", "report"), "Дом" to listOf("lost")), groups(ArrangeBy.LIST))
        val work = arrangeGroups(tasks, lists, tags, { emptyList() }, ArrangeBy.LIST) { "" }.first { it.key == "list:work" }
        assertEquals("💼", work.icon)
    }

    @Test
    fun byTag_inEachOfItsTags_untaggedLast_deletedTagsDoNotCount() {
        assertEquals(
            listOf("#срочное" to listOf("report"), "#звонки" to listOf("call", "report"), "Без тега" to listOf("idea", "lost")),
            groups(ArrangeBy.TAG),
        )
    }

    @Test
    fun byPriority_highestFirst() {
        assertEquals(listOf("P3" to listOf("report"), "P1" to listOf("lost"), "P0" to listOf("idea", "call")), groups(ArrangeBy.PRIORITY))
    }

    @Test
    fun hiddenListsAreLeftOutOfEveryGrouping() {
        assertEquals(listOf("Без тега" to listOf("idea", "lost")), groups(ArrangeBy.TAG, setOf("work")))
    }
}
