package com.claudecode.countdown.domain

import com.claudecode.countdown.data.db.Task
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.temporal.ChronoUnit

data class Due(val at: Long, val isAllDay: Boolean, val timeZone: String)

fun allDayDue(date: LocalDate, zone: ZoneId = ZoneId.systemDefault()) =
    Due(date.atStartOfDay(zone).toInstant().toEpochMilli(), true, zone.id)

fun timedDue(date: LocalDate, time: LocalTime, zone: ZoneId = ZoneId.systemDefault()) =
    Due(date.atTime(time).atZone(zone).toInstant().toEpochMilli(), false, zone.id)

fun today(zone: ZoneId = ZoneId.systemDefault()): LocalDate = LocalDate.now(zone)

fun localTimeOf(millis: Long, zone: ZoneId = ZoneId.systemDefault()): LocalTime =
    Instant.ofEpochMilli(millis).atZone(zone).toLocalTime()

fun localDateOf(millis: Long, zone: ZoneId = ZoneId.systemDefault()): LocalDate =
    Instant.ofEpochMilli(millis).atZone(zone).toLocalDate()

/** [lengthNeedsTime]: for a task, whose length means nothing without a time (see QuickAddParser.parse). */
fun parseQuickAdd(text: String, lengthNeedsTime: Boolean = false): com.claudecode.tiktak.core.QuickAddResult =
    com.claudecode.tiktak.core.QuickAddParser(today(), LocalTime.now()).parse(text, lengthNeedsTime)

/**
 * How many days the day of a timed entry in its own zone is after its day here (-1, 0 or 1): a
 * repeat's weekdays and skipped days (exDates) are days of its own zone. 0 unless travelling.
 */
internal fun Task.seriesOffset(deviceZone: ZoneId = ZoneId.systemDefault()): Long {
    val due = dueAt ?: return 0
    if (isAllDay || timeZone == null || timeZone == deviceZone.id) return 0
    val own = runCatching { ZoneId.of(timeZone) }.getOrNull() ?: return 0
    return ChronoUnit.DAYS.between(localDateOf(due, deviceZone), localDateOf(due, own))
}
