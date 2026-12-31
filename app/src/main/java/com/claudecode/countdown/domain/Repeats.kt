package com.claudecode.countdown.domain

import com.claudecode.countdown.data.db.RepeatFrom
import com.claudecode.countdown.data.db.Task
import com.claudecode.tiktak.core.RepeatRule
import com.claudecode.tiktak.core.describe
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

private fun Task.zone(): ZoneId = timeZone?.let { runCatching { ZoneId.of(it) }.getOrNull() } ?: ZoneId.systemDefault()

/**
 * The same task moved to its next occurrence, or null when the series is over.
 * Keeps the time of day in the task's own zone; startAt shifts by the same amount as dueAt. Days taken
 * out of the series (moved on their own, see [editSeries]) are passed over. Without [catchUp] an
 * overdue series goes just one step on, even if that is in the past too.
 */
fun Task.nextOccurrence(completedAt: Long, catchUp: Boolean = true): Task? {
    val rule = RepeatRule.parse(repeatRule) ?: return null
    val due = dueAt ?: return null
    val zone = zone()
    val dueDateTime = Instant.ofEpochMilli(due).atZone(zone)
    val base = if (repeatFrom == RepeatFrom.COMPLETION) Instant.ofEpochMilli(completedAt).atZone(zone).toLocalDate()
    else dueDateTime.toLocalDate()

    var nextDate = rule.nextAfter(base) ?: return null
    var nextRule = rule.advanced()
    // Catch up an overdue series so completing it lands in the future, like TickTick.
    val today = LocalDate.now(zone)
    val skipped = skippedDays()
    while ((catchUp && repeatFrom == RepeatFrom.DUE && nextDate.isBefore(today)) || nextDate in skipped) {
        nextDate = nextRule.nextAfter(nextDate) ?: return null
        nextRule = nextRule.advanced()
    }
    val nextDue = nextDate.atTime(dueDateTime.toLocalTime()).atZone(zone).toInstant().toEpochMilli()
    val shift = nextDue - due
    return copy(
        dueAt = nextDue,
        startAt = startAt?.plus(shift),
        repeatRule = nextRule.toRRule(),
        exDates = skipped.filter { it > nextDate }.toSet().toExDates(),
    )
}

/** The moment [at] of the task that many days later, at the same time of day in the task's zone. */
fun Task.daysLater(at: Long, days: Long): Long = Instant.ofEpochMilli(at).atZone(zone()).plusDays(days).toInstant().toEpochMilli()

fun Task.repeatDescription(): String? =
    RepeatRule.parse(repeatRule)?.describe()

