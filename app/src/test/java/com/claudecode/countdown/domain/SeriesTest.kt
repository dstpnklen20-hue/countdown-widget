package com.claudecode.countdown.domain

import com.claudecode.countdown.data.db.Reminder
import com.claudecode.countdown.data.db.Task
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId

class SeriesTest {
    private val zone = ZoneId.systemDefault()
    private val monday = LocalDate.of(2026, 10, 5)

    /** A daily event 9:00–10:00 from Monday. */
    private fun daily(rule: String = "FREQ=DAILY") = Task(
        title = "Планёрка", isEvent = true, repeatRule = rule,
        startAt = timedDue(monday, LocalTime.of(9, 0)).at, dueAt = timedDue(monday, LocalTime.of(10, 0)).at,
    )

    private fun days(tasks: List<Task>, to: LocalDate = monday.plusDays(6)) =
        calendarEntries(tasks, monday, to).toSortedMap().mapValues { (_, list) -> list.map { localTimeOf(it.task.atOccurrence(it.occurrence).startAt!!) } }

    private fun Task.at(day: LocalDate, from: Int, to: Int) =
        copy(startAt = timedDue(day, LocalTime.of(from, 0)).at, dueAt = timedDue(day, LocalTime.of(to, 0)).at)

    @Test
    fun deletingOneOccurrenceSkipsOnlyThatDay() {
        val master = daily()
        val change = deleteFromSeries(master, monday.plusDays(2), SeriesScope.ONE)
        val shown = days(change.save)
        assertEquals(6, shown.size)
        assertTrue(monday.plusDays(2) !in shown)
    }

    @Test
    fun movingOneOccurrenceLeavesTheRestInPlace() {
        val master = daily()
        val wednesday = monday.plusDays(2)
        val change = editSeries(master, wednesday, master.at(wednesday, 14, 15), SeriesScope.ONE, now = 1)
        val shown = days(change.save)
        assertEquals(listOf(LocalTime.of(14, 0)), shown[wednesday])
        assertEquals(listOf(LocalTime.of(9, 0)), shown[monday.plusDays(3)])
        assertEquals(master.id, change.save[1].seriesId)
        assertNull(change.save[1].repeatRule)
    }

    @Test
    fun changingFollowingSplitsTheSeries() {
        val master = daily()
        val thursday = monday.plusDays(3)
        val change = editSeries(master, thursday, master.at(thursday, 18, 19), SeriesScope.FOLLOWING, now = 1)
        val shown = days(change.save)
        assertEquals(listOf(LocalTime.of(9, 0)), shown[monday.plusDays(2)])
        assertEquals(listOf(LocalTime.of(18, 0)), shown[thursday])
        assertEquals(listOf(LocalTime.of(18, 0)), shown[monday.plusDays(6)])
    }

    @Test
    fun followingKeepsTheTotalOfACountedSeries() {
        val master = daily("FREQ=DAILY;COUNT=5")
        val change = editSeries(master, monday.plusDays(2), master.at(monday.plusDays(2), 18, 19), SeriesScope.FOLLOWING, now = 1)
        assertEquals(5, days(change.save).size)
    }

    @Test
    fun changingAllMovesTheWholeSeries() {
        val master = daily()
        val wednesday = monday.plusDays(2)
        // Wednesday's occurrence moved to 7:00 on Thursday: every one moves a day later, to 7:00.
        val change = editSeries(master, wednesday, master.at(wednesday.plusDays(1), 7, 8), SeriesScope.ALL, now = 1)
        val shown = days(change.save)
        assertTrue(monday !in shown)
        assertEquals(listOf(LocalTime.of(7, 0)), shown[monday.plusDays(1)])
        assertEquals(master.id, change.save.single().id)
    }

    @Test
    fun deletingFollowingEndsTheSeries() {
        val change = deleteFromSeries(daily(), monday.plusDays(3), SeriesScope.FOLLOWING)
        assertEquals(3, days(change.save).size)
        assertEquals(listOf(daily().id).size, 1)
        val fromStart = deleteFromSeries(daily(), monday, SeriesScope.FOLLOWING)
        assertEquals(1, fromStart.delete.size)
    }

    @Test
    fun aBlockCanBeAsShortAsFiveMinutes() {
        val master = daily()
        val short = master.shifted(monday, 0, -55, zone)
        assertEquals(5 * 60_000L, short.dueAt!! - short.startAt!!)
        val tooShort = master.shifted(monday, 0, -58, zone)
        assertEquals(5 * 60_000L, tooShort.dueAt!! - tooShort.startAt!!)
        // Any minute is kept as it is, not rounded to a quarter hour.
        assertEquals(LocalTime.of(9, 7), localTimeOf(master.shifted(monday, 7, 7, zone).startAt!!))
    }

    @Test
    fun snoozedReminderOfARepeatingEventFiresTodayNotTomorrow() {
        val after = timedDue(monday, LocalTime.of(9, 1)).at
        val snoozed = Reminder(taskId = "x", offsetMinutes = 0, snoozedUntil = after + 10 * 60_000L)
        assertEquals(after + 10 * 60_000L, reminderTrigger(daily(), snoozed, after = after))
        // Once the snooze has fired, the series goes on with tomorrow.
        assertEquals(timedDue(monday.plusDays(1), LocalTime.of(9, 0)).at, reminderTrigger(daily(), snoozed, after = after + 11 * 60_000L))
    }

    @Test
    fun reminderSkipsADeletedOccurrence() {
        val master = deleteFromSeries(daily(), monday.plusDays(1), SeriesScope.ONE).save.single()
        val reminder = Reminder(taskId = master.id, offsetMinutes = 0)
        // After Monday's reminder the next one is on Wednesday: Tuesday is skipped.
        val after = timedDue(monday, LocalTime.of(9, 30)).at
        assertEquals(timedDue(monday.plusDays(2), LocalTime.of(9, 0)).at, reminderTrigger(master, reminder, after = after))
    }

    /** The same as a daily task: ticked off, so its row is the nearest occurrence. */
    private fun dailyTask(rule: String = "FREQ=DAILY") = daily(rule).copy(isEvent = false)

    @Test
    fun movingTheNearestTaskAloneSendsTheSeriesToTheNextDay() {
        val master = dailyTask()
        val change = editSeries(master, monday, master.at(monday, 11, 12), SeriesScope.ONE, now = 1)
        val (series, moved) = change.save
        assertEquals(master.id, series.id)
        // Not on Monday any more: in the lists the task must not stand there twice.
        assertEquals(monday.plusDays(1), series.dueDay(zone))
        assertNull(moved.repeatRule)
        val shown = days(change.save)
        assertEquals(listOf(LocalTime.of(11, 0)), shown[monday])
        for (i in 1L..6L) assertEquals(listOf(LocalTime.of(9, 0)), shown[monday.plusDays(i)])
    }

    @Test
    fun movingALaterTaskAloneLeavesTheRestAndIsPassedOverWhenTicking() {
        val master = dailyTask("FREQ=DAILY;COUNT=5")
        val tuesday = monday.plusDays(1)
        val change = editSeries(master, tuesday, master.at(tuesday, 14, 15), SeriesScope.ONE, now = 1)
        val shown = days(change.save)
        assertEquals(5, shown.size)
        assertEquals(listOf(LocalTime.of(14, 0)), shown[tuesday])
        assertEquals(listOf(LocalTime.of(9, 0)), shown[monday])
        val next = change.save[0].nextOccurrence(master.dueAt!!, catchUp = false)!!
        assertEquals(monday.plusDays(2), next.dueDay(zone))
        assertEquals("FREQ=DAILY;COUNT=3", next.repeatRule)
        assertNull(next.exDates)
    }

    @Test
    fun movingTheLastTaskOfASeriesAloneEndsIt() {
        val master = dailyTask("FREQ=DAILY;COUNT=1")
        val moved = editSeries(master, monday, master.at(monday, 11, 12), SeriesScope.ONE, now = 1).save.single()
        assertEquals(master.id, moved.id)
        assertNull(moved.repeatRule)
    }

    @Test
    fun movingFollowingOrAllTasks() {
        val master = dailyTask()
        val thursday = monday.plusDays(3)
        val following = days(editSeries(master, thursday, master.at(thursday, 18, 19), SeriesScope.FOLLOWING, now = 1).save)
        assertEquals(listOf(LocalTime.of(9, 0)), following[monday.plusDays(2)])
        assertEquals(listOf(LocalTime.of(18, 0)), following[thursday])
        assertEquals(listOf(LocalTime.of(18, 0)), following[monday.plusDays(5)])
        val all = days(editSeries(master, thursday, master.at(thursday, 18, 19), SeriesScope.ALL, now = 1).save)
        assertEquals(7, all.size)
        assertTrue(all.values.all { it == listOf(LocalTime.of(18, 0)) })
    }

    @Test
    fun aWeeklySeriesMovedToAnotherDayRepeatsOnThatDay() {
        val master = dailyTask("FREQ=WEEKLY;BYDAY=MO").copy(exDates = "2026-10-19")
        val next = monday.plusWeeks(1)
        val all = editSeries(master, next, master.at(next.plusDays(2), 9, 10), SeriesScope.ALL, now = 1).save
        assertEquals("FREQ=WEEKLY;BYDAY=WE", all.single().repeatRule)
        assertEquals("2026-10-21", all.single().exDates)
        val following = days(editSeries(master, next, master.at(next.plusDays(2), 9, 10), SeriesScope.FOLLOWING, now = 1).save, monday.plusWeeks(4))
        assertEquals(setOf(monday, LocalDate.of(2026, 10, 14), LocalDate.of(2026, 10, 28)), following.keys)
    }

    @Test
    fun aDailySeriesBegunYearsAgoStillGoesOnWithItsSkippedDays() {
        val master = daily().at(monday.minusDays(1500), 9, 10).copy(exDates = monday.plusDays(1).toString())
        val shown = days(listOf(master))
        assertEquals(6, shown.size)
        assertTrue(monday.plusDays(1) !in shown)
    }

    @Test
    fun theLastThursdayMovedToTheNextDayGoesOnOnFridays() {
        val thursday = LocalDate.of(2026, 10, 29)
        val master = daily("FREQ=MONTHLY;BYDAY=-1TH").at(thursday, 12, 13)
        val saved = editSeries(master, thursday, master.shifted(thursday, 1440, 1440), SeriesScope.ALL, now = 1).save.single()
        assertEquals("FREQ=MONTHLY;BYDAY=-1FR", saved.repeatRule)
    }

    @Test
    fun deletingTheNearestRepeatOfATaskGoesOnToTheNextOne() {
        val change = deleteFromSeries(daily().copy(isEvent = false), monday, SeriesScope.ONE)
        assertEquals(listOf(monday.plusDays(1)), change.save.map { it.dueDay() })
        assertTrue(change.delete.isEmpty())
    }

    @Test
    fun weekdaysAreThoseOfTheZoneTheSeriesWasMadeIn() {
        // Every weekday at 9:00 in Baku is Sunday to Thursday, 21:00 or 22:00, in Los Angeles.
        val baku = ZoneId.of("Asia/Baku")
        val event = Task(
            title = "Созвон", isEvent = true, repeatRule = "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", timeZone = baku.id,
            startAt = timedDue(monday, LocalTime.of(9, 0), baku).at, dueAt = timedDue(monday, LocalTime.of(10, 0), baku).at,
        )
        val shown = calendarEntries(listOf(event), monday.minusDays(1), monday.plusDays(5), zone = ZoneId.of("America/Los_Angeles")).keys
        assertEquals((-1L..3L).map { monday.plusDays(it) }.toSet(), shown)
    }
}
