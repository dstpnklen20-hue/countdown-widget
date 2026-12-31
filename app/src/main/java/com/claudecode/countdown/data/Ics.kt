package com.claudecode.countdown.data

import com.claudecode.countdown.data.TaskRepository.ReminderSpec
import com.claudecode.countdown.data.db.Task
import com.claudecode.countdown.data.db.TaskStatus
import com.claudecode.countdown.domain.allDayDue
import com.claudecode.countdown.domain.dueDay
import com.claudecode.countdown.domain.movedRule
import com.claudecode.countdown.domain.skippedDays
import com.claudecode.countdown.domain.toExDates
import com.claudecode.tiktak.core.RepeatRule
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.UUID

/** One VEVENT or VTODO read from a file: the entry and its reminders (minutes before). */
data class IcsItem(val task: Task, val reminders: List<Int>)

/**
 * iCalendar (RFC 5545) files: import events and tasks from other calendars, export ours. Covers
 * what the app stores: title, description, place, start/end or due, all-day, RRULE, EXDATE,
 * VALARM triggers and the done state of tasks.
 */
object Ics {
    private val DATE = DateTimeFormatter.BASIC_ISO_DATE
    private val LOCAL = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss")

    /** Reads the file and stores what is in it; an entry seen before (same UID) is updated. Returns how many. */
    suspend fun import(repo: TaskRepository, text: String, calendarId: String?): Int {
        val items = parse(text)
        for (item in items) {
            val existing = repo.get(item.task.id)
            val specs = item.reminders.map { ReminderSpec(it) }
            if (existing == null) {
                if (item.task.isEvent) repo.saveEvent(item.task.copy(calendarId = calendarId), specs)
                else {
                    repo.create(item.task)
                    for (m in item.reminders) repo.addReminder(item.task.id, m)
                }
                continue
            }
            val had = repo.remindersOf(existing.id)
            val sameReminders = item.reminders.toSet() == had.mapNotNull { it.offsetMinutes }.toSet()
            val task = importedOver(existing, item.task)
            if (task == existing && (sameReminders || !existing.isEvent)) continue
            // Stored as it is: [TaskRepository.saveEvent] is for one occurrence changed in the editor.
            if (existing.isEvent && !sameReminders) repo.setReminders(existing.id, specs)
            repo.update(task)
        }
        return items.size
    }

    /**
     * [existing] with what the file changed in it. A file can't say everything (its list, colour,
     * priority...) and says some things roughly (an event with no length is written as half an hour), so
     * what reads the same as [existing] itself would after a trip through a file stays as it is.
     */
    fun importedOver(existing: Task, read: Task, zone: ZoneId = ZoneId.systemDefault()): Task {
        val own = if (existing.dueAt == null) null else parse(write(listOf(IcsItem(existing, emptyList())), zone), zone).firstOrNull()?.task
        var out = existing
        if (own?.title != read.title) out = out.copy(title = read.title)
        if (own?.content != read.content) out = out.copy(content = read.content)
        if (own?.location != read.location) out = out.copy(location = read.location)
        if (own == null || own.startAt != read.startAt || own.dueAt != read.dueAt || own.isAllDay != read.isAllDay) {
            // A moment (a countdown, an event with no length) was written as half an hour: it stays a moment.
            val moment = !read.isAllDay && (existing.startAt == null || existing.startAt == existing.dueAt) && read.startAt != null && read.dueAt == read.startAt + 30 * 60_000L
            out = out.copy(
                startAt = if (moment && existing.startAt == null) null else read.startAt, dueAt = if (moment) read.startAt else read.dueAt,
                isAllDay = read.isAllDay, timeZone = read.timeZone, startZone = null, endZone = null,
            )
        }
        if (own?.repeatRule != read.repeatRule) out = out.copy(repeatRule = read.repeatRule)
        if (own?.exDates != read.exDates) out = out.copy(exDates = read.exDates)
        if (!existing.isEvent && !read.isEvent && read.isDone != existing.isDone) out = out.copy(status = read.status, completedAt = read.completedAt)
        return if (existing.deleted) out.copy(deleted = false) else out
    }

    suspend fun export(repo: TaskRepository, tasks: List<Task>): String =
        write(tasks.filter { !it.deleted && it.dueAt != null }.map { t -> IcsItem(t, repo.remindersOf(t.id).mapNotNull { it.offsetMinutes }) })

    // --- Reading ---

    private class Prop(val name: String, val params: Map<String, String>, val value: String)

    fun parse(text: String, zone: ZoneId = ZoneId.systemDefault()): List<IcsItem> {
        // Long lines are folded: a line starting with a space or tab continues the previous one.
        val lines = mutableListOf<String>()
        for (raw in text.replace("\r\n", "\n").replace('\r', '\n').split('\n')) {
            if ((raw.startsWith(" ") || raw.startsWith("\t")) && lines.isNotEmpty()) lines[lines.lastIndex] += raw.substring(1)
            else if (raw.isNotBlank()) lines += raw
        }
        val out = mutableListOf<IcsItem>()
        var props: MutableList<Prop>? = null
        var alarms = mutableListOf<Int>()
        var inAlarm = false
        var kind = ""
        for (line in lines) {
            val prop = parseLine(line) ?: continue
            when {
                prop.name == "BEGIN" && (prop.value == "VEVENT" || prop.value == "VTODO") -> {
                    props = mutableListOf(); alarms = mutableListOf(); kind = prop.value
                }
                prop.name == "BEGIN" && prop.value == "VALARM" -> inAlarm = true
                prop.name == "END" && prop.value == "VALARM" -> inAlarm = false
                prop.name == "END" && (prop.value == "VEVENT" || prop.value == "VTODO") -> {
                    props?.let { p -> toItem(p, alarms, kind == "VEVENT", zone)?.let(out::add) }
                    props = null
                }
                inAlarm -> if (prop.name == "TRIGGER") triggerMinutes(prop.value)?.let(alarms::add)
                else -> props?.add(prop)
            }
        }
        return out
    }

    private fun parseLine(line: String): Prop? {
        // NAME;PARAM=V;PARAM=V:VALUE — the value may contain ':' itself.
        var quoted = false
        var colon = -1
        for ((i, c) in line.withIndex()) {
            if (c == '"') quoted = !quoted
            if (c == ':' && !quoted) { colon = i; break }
        }
        if (colon < 0) return null
        val head = line.substring(0, colon).split(';')
        val params = head.drop(1).mapNotNull { p -> p.split('=', limit = 2).takeIf { it.size == 2 }?.let { it[0].uppercase() to it[1].trim('"') } }.toMap()
        return Prop(head[0].uppercase(), params, line.substring(colon + 1))
    }

    /** One pass over the pairs, so the "n" of "C:\new" (written with two backslashes) is not a line break. */
    private fun unescape(s: String) = Regex("""\\([nN,;\\])""").replace(s) { m -> if (m.groupValues[1].lowercase() == "n") "\n" else m.groupValues[1] }

    /** Our own files name an entry by its id. */
    private val OWN_UID = Regex("""^([0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})@tiktak$""")

    private class When(val at: Long, val allDay: Boolean, val date: LocalDate)

    private fun parseWhen(p: Prop, zone: ZoneId): When? = runCatching {
        val v = p.value.trim()
        if (p.params["VALUE"] == "DATE" || v.length == 8) {
            val d = LocalDate.parse(v.take(8), DATE)
            When(allDayDue(d, zone).at, true, d)
        } else {
            val local = LocalDateTime.parse(v.take(15), LOCAL)
            val z = when {
                v.endsWith("Z") -> ZoneOffset.UTC
                p.params["TZID"] != null -> runCatching { ZoneId.of(p.params["TZID"]) }.getOrDefault(zone)
                else -> zone
            }
            val at = local.atZone(z).toInstant()
            When(at.toEpochMilli(), false, at.atZone(zone).toLocalDate())
        }
    }.getOrNull()

    /** "-PT15M", "-P1D", "-PT1H30M", "PT0S" → minutes before the start. */
    fun triggerMinutes(value: String): Int? {
        val m = Regex("""^(-)?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$""").find(value.trim()) ?: return null
        val (sign, w, d, h, min) = m.destructured
        val total = (w.toIntOrNull() ?: 0) * 7 * 1440 + (d.toIntOrNull() ?: 0) * 1440 + (h.toIntOrNull() ?: 0) * 60 + (min.toIntOrNull() ?: 0)
        return if (sign == "-" || total == 0) total else null
    }

    private fun toItem(props: List<Prop>, alarms: List<Int>, event: Boolean, zone: ZoneId): IcsItem? {
        fun one(name: String) = props.firstOrNull { it.name == name }
        val uid = one("UID")?.value ?: UUID.randomUUID().toString()
        val title = one("SUMMARY")?.value?.let(::unescape)?.trim().orEmpty().ifEmpty { "(Без названия)" }
        val id = OWN_UID.find(uid.trim())?.groupValues?.get(1)?.lowercase() ?: UUID.nameUUIDFromBytes("ics:$uid".toByteArray()).toString()
        // Files count a series by the days it starts on, Tik Tak by the days it ends on.
        val rrule = one("RRULE")?.value?.let { RepeatRule.parse(it)?.toRRule() }
        val content = one("DESCRIPTION")?.value?.let(::unescape).orEmpty()
        val location = one("LOCATION")?.value?.let(::unescape)?.trim()?.ifEmpty { null }
        fun rule(first: LocalDate, last: LocalDate) = movedRule(rrule, ChronoUnit.DAYS.between(first, last), last)
        fun skipped(first: LocalDate, last: LocalDate) = props.filter { it.name == "EXDATE" }
            .flatMap { p -> p.value.split(',').mapNotNull { v -> parseWhen(Prop("EXDATE", p.params, v), zone)?.date } }
            .map { it.plusDays(ChronoUnit.DAYS.between(first, last)) }.toSet().toExDates()
        if (!event) {
            val due = one("DUE")?.let { parseWhen(it, zone) } ?: one("DTSTART")?.let { parseWhen(it, zone) }
            val done = one("STATUS")?.value == "COMPLETED"
            val begin = if (one("DUE") != null) one("DTSTART")?.let { parseWhen(it, zone) }?.takeIf { due != null && it.at < due.at } else null
            return IcsItem(
                Task(
                    id = id, title = title, content = content, startAt = begin?.at, dueAt = due?.at, isAllDay = due?.allDay ?: false,
                    timeZone = zone.id, repeatRule = if (due == null) rrule else rule(begin?.date ?: due.date, due.date),
                    exDates = due?.let { skipped(begin?.date ?: it.date, it.date) }, status = if (done) TaskStatus.DONE else TaskStatus.OPEN,
                    completedAt = if (done) System.currentTimeMillis() else null,
                ),
                alarms,
            )
        }
        val start = one("DTSTART")?.let { parseWhen(it, zone) } ?: return null
        var end = one("DTEND")?.let { parseWhen(it, zone) }
        if (end == null) {
            val minutes = one("DURATION")?.value?.removePrefix("+")?.let { triggerMinutes("-$it") }
            end = when {
                minutes != null && start.allDay -> When(allDayDue(start.date.plusDays((minutes / 1440).toLong()), zone).at, true, start.date.plusDays((minutes / 1440).toLong()))
                minutes != null -> When(start.at + minutes * 60_000L, false, start.date)
                start.allDay -> When(allDayDue(start.date.plusDays(1), zone).at, true, start.date.plusDays(1))
                else -> start
            }
        }
        val task = if (start.allDay) {
            // The end of an all-day event is the day after its last day.
            val last = maxOf(start.date, end.date.minusDays(1))
            Task(id = id, title = title, isEvent = true, isAllDay = true, startAt = start.at, dueAt = allDayDue(last, zone).at, timeZone = zone.id)
        } else {
            Task(id = id, title = title, isEvent = true, startAt = start.at, dueAt = maxOf(end.at, start.at), timeZone = zone.id)
        }
        val last = task.dueDay(zone) ?: start.date
        return IcsItem(task.copy(content = content, location = location, repeatRule = rule(start.date, last), exDates = skipped(start.date, last)), alarms)
    }

    // --- Writing ---

    private fun escape(s: String) = s.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")

    /** Lines longer than 75 characters are folded, as the format asks. */
    private fun StringBuilder.line(text: String) {
        var rest = text
        var first = true
        while (rest.isNotEmpty()) {
            val take = if (first) 75 else 74
            if (!first) append(' ')
            append(rest.take(take)).append("\r\n")
            rest = rest.drop(take)
            first = false
        }
    }

    private fun utc(at: Long) = LocalDateTime.ofInstant(Instant.ofEpochMilli(at), ZoneOffset.UTC).format(LOCAL) + "Z"

    fun write(items: List<IcsItem>, zone: ZoneId = ZoneId.systemDefault()): String = buildString {
        line("BEGIN:VCALENDAR")
        line("VERSION:2.0")
        line("PRODID:-//Tik Tak//RU")
        line("CALSCALE:GREGORIAN")
        val stamp = utc(System.currentTimeMillis())
        for ((t, reminders) in items) {
            val due = t.dueAt ?: continue
            val kind = if (t.isEvent || t.displayMode == com.claudecode.countdown.data.db.DisplayMode.COUNTDOWN) "VEVENT" else "VTODO"
            line("BEGIN:$kind")
            line("UID:${t.id}@tiktak")
            line("DTSTAMP:$stamp")
            line("SUMMARY:${escape(t.title)}")
            if (kind == "VEVENT") {
                val start = t.startAt?.takeIf { it <= due } ?: due
                if (t.isAllDay) {
                    val first = Instant.ofEpochMilli(start).atZone(zone).toLocalDate()
                    val last = t.dueDay(zone) ?: first
                    line("DTSTART;VALUE=DATE:${first.format(DATE)}")
                    line("DTEND;VALUE=DATE:${last.plusDays(1).format(DATE)}")
                } else {
                    line("DTSTART:${utc(start)}")
                    line("DTEND:${utc(if (due > start) due else start + 30 * 60_000L)}")
                }
            } else {
                t.startAt?.takeIf { it < due }?.let { start ->
                    line(if (t.isAllDay) "DTSTART;VALUE=DATE:${Instant.ofEpochMilli(start).atZone(zone).toLocalDate().format(DATE)}" else "DTSTART:${utc(start)}")
                }
                line(if (t.isAllDay) "DUE;VALUE=DATE:${(t.dueDay(zone) ?: LocalDate.now()).format(DATE)}" else "DUE:${utc(due)}")
                line("STATUS:" + if (t.isDone) "COMPLETED" else "NEEDS-ACTION")
            }
            // Tik Tak counts a series by the days it ends on, files by the days it starts on.
            val from = Instant.ofEpochMilli(t.startAt?.takeIf { it <= due } ?: due).atZone(zone)
            val lead = t.dueDay(zone)?.let { ChronoUnit.DAYS.between(from.toLocalDate(), it) } ?: 0
            movedRule(t.repeatRule, -lead, from.toLocalDate())?.let { line("RRULE:$it") }
            val skipped = t.skippedDays().sorted().map { it.minusDays(lead) }
            if (skipped.isNotEmpty()) {
                if (t.isAllDay) line("EXDATE;VALUE=DATE:" + skipped.joinToString(",") { it.format(DATE) })
                else line("EXDATE:" + skipped.joinToString(",") { utc(it.atTime(from.toLocalTime()).atZone(zone).toInstant().toEpochMilli()) })
            }
            t.location?.let { line("LOCATION:${escape(it)}") }
            if (t.content.isNotBlank()) line("DESCRIPTION:${escape(t.content)}")
            for (m in reminders) {
                line("BEGIN:VALARM")
                line("ACTION:DISPLAY")
                line("DESCRIPTION:${escape(t.title)}")
                line("TRIGGER:" + if (m == 0) "PT0S" else "-PT${m}M")
                line("END:VALARM")
            }
            line("END:$kind")
        }
        line("END:VCALENDAR")
    }
}
