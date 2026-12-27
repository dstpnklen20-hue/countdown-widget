package com.claudecode.countdown.domain

import com.claudecode.countdown.data.db.DisplayMode
import com.claudecode.countdown.data.db.Priority
import com.claudecode.countdown.data.db.Tag
import com.claudecode.countdown.data.db.Task
import com.claudecode.countdown.data.db.TaskList

/** How the "Распланировать" panel of the calendar sorts its tasks into groups (TickTick's List / Tag / Priority). */
enum class ArrangeBy(val label: String) { LIST("Список"), TAG("Тег"), PRIORITY("Приоритет") }

/** A titled group of the panel; [key] is stable, to remember which groups are folded. */
data class ArrangeGroup(val key: String, val title: String, val icon: String?, val color: Int?, val tasks: List<Task>)

/**
 * Open tasks without a date, in groups. A task with several tags is in each of their groups; those
 * without any come last. Empty groups are left out. The site: web/src/ui/ArrangePanel.tsx.
 */
fun arrangeGroups(
    tasks: List<Task>,
    lists: List<TaskList>,
    tags: List<Tag>,
    tagIdsOf: (Task) -> Collection<String>,
    by: ArrangeBy,
    hiddenLists: Set<String> = emptySet(),
    priorityTitle: (Int) -> String,
): List<ArrangeGroup> {
    val open = tasks.filter {
        it.dueAt == null && !it.isDone && !it.isEvent && it.displayMode != DisplayMode.COUNTDOWN && it.parentId == null && it.listId !in hiddenLists
    }.sortedBy { it.sortOrder }
    val groups = when (by) {
        ArrangeBy.LIST -> {
            val byList = open.groupBy { it.listId }
            lists.sortedWith(compareBy({ !it.isInbox }, { it.sortOrder })).map { l ->
                val name = if (l.isInbox) ListName(null, "Входящие") else splitListName(l.name)
                ArrangeGroup("list:${l.id}", name.text, name.icon, l.color, byList[l.id].orEmpty())
            }
        }
        ArrangeBy.TAG -> {
            val byTag = HashMap<String, MutableList<Task>>()
            val known = tags.mapTo(HashSet()) { it.id }
            val untagged = ArrayList<Task>()
            for (t in open) {
                val ids = tagIdsOf(t).filter { it in known }
                if (ids.isEmpty()) untagged += t else ids.distinct().forEach { byTag.getOrPut(it) { ArrayList() } += t }
            }
            tags.sortedWith(compareBy({ it.sortOrder }, { it.name.lowercase() })).map { ArrangeGroup("tag:${it.id}", "#${it.name}", null, it.color, byTag[it.id].orEmpty()) } +
                ArrangeGroup("tag:none", "Без тега", null, null, untagged)
        }
        ArrangeBy.PRIORITY -> listOf(Priority.HIGH, Priority.MEDIUM, Priority.LOW, Priority.NONE).map { p ->
            ArrangeGroup("priority:$p", priorityTitle(p), null, null, open.filter { it.priority == p })
        }
    }
    return groups.filter { it.tasks.isNotEmpty() }
}
