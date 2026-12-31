package com.claudecode.tiktak.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.DayOfWeek.MONDAY
import java.time.DayOfWeek.THURSDAY
import java.time.DayOfWeek.TUESDAY
import java.time.LocalDate
import java.time.LocalTime

class QuickAddParserTest {
    // Monday, 28 September 2026, 14:00.
    private val today = LocalDate.of(2026, 9, 28)
    private val parser = QuickAddParser(today, LocalTime.of(14, 0))
    private fun p(s: String) = parser.parse(s)
    private fun t(h: Int, m: Int = 0) = LocalTime.of(h, m)

    @Test
    fun specExample() {
        val r = p("завтра в 10 позвонить !высокий #работа")
        assertEquals("позвонить", r.title)
        assertEquals(today.plusDays(1), r.date)
        assertEquals(t(10), r.time)
        assertEquals(3, r.priority)
        assertEquals(listOf("работа"), r.tags)
    }

    @Test
    fun eventWithLengthOrRange() {
        val r = p("Встреча завтра в 15:00 2 часа")
        assertEquals("Встреча", r.title)
        assertEquals(today.plusDays(1), r.date)
        assertEquals(t(15), r.time)
        assertEquals(120, r.durationMinutes)
        assertEquals(true, r.dateGiven)

        val range = p("Планёрка с 10 до 11:30")
        assertEquals("Планёрка", range.title)
        assertEquals(t(10), range.time)
        assertEquals(t(11, 30), range.endTime)
        assertEquals(false, range.dateGiven)

        val colon = p("Lecture 9:00-10:30 tomorrow")
        assertEquals("Lecture", colon.title)
        assertEquals(t(9), colon.time)
        assertEquals(t(10, 30), colon.endTime)

        assertEquals(30, p("Созвон в 16 на полчаса").durationMinutes)
        assertEquals(90, p("Тренировка полтора часа").durationMinutes)
        assertEquals(60, p("Обед на час").durationMinutes)
        assertEquals(45, p("Run for 45 min").durationMinutes)
        assertEquals(t(17, 0), p("с 5 до 7 вечера кино").time)
    }

    @Test
    fun hoursWordAfterTimeIsNotLeftInTitle() {
        val r = p("в 2 часа дня врач")
        assertEquals("врач", r.title)
        assertEquals(t(14), r.time)
        assertNull(r.durationMinutes)
        // "через 2 часа" is a moment, not a length.
        assertNull(p("через 2 часа позвонить").durationMinutes)
    }

    @Test
    fun englishExample() {
        val r = p("call mom tomorrow at 5pm !high #family ~Home")
        assertEquals("call mom", r.title)
        assertEquals(today.plusDays(1), r.date)
        assertEquals(t(17), r.time)
        assertEquals(3, r.priority)
        assertEquals(listOf("family"), r.tags)
        assertEquals("Home", r.listName)
    }

    @Test
    fun plainTitleIsUntouched() {
        val r = p("Купить 10 яиц и молоко")
        assertEquals("Купить 10 яиц и молоко", r.title)
        assertNull(r.date)
        assertNull(r.time)
        assertNull(r.priority)
    }

    @Test
    fun relativeDaysAndHours() {
        assertEquals(today.plusDays(3), p("через 3 дня отчёт").date)
        val inTwoHours = p("через 2 часа выключить духовку")
        assertEquals("выключить духовку", inTwoHours.title)
        assertEquals(today, inTwoHours.date)
        assertEquals(t(16), inTwoHours.time)
        assertEquals(t(15), p("in an hour stretch").time)
        assertEquals(today.plusWeeks(1), p("через неделю визит").date)
        assertEquals(today.plusDays(2), p("послезавтра встреча").date)
    }

    @Test
    fun weekdays() {
        assertEquals(LocalDate.of(2026, 10, 2), p("в пятницу сдать проект").date)
        assertEquals("сдать проект", p("в пятницу сдать проект").title)
        assertEquals(LocalDate.of(2026, 9, 30), p("meeting on wed").date)
        assertEquals(today, p("понедельник планёрка").date)
        assertEquals(LocalDate.of(2026, 10, 5), p("в следующий понедельник планёрка").date)
        // A short name without a preposition is just a word.
        assertEquals("sun cream", p("sun cream").title)
    }

    @Test
    fun absoluteDates() {
        assertEquals(LocalDate.of(2026, 10, 15), p("15 октября день рождения").date)
        assertEquals(LocalDate.of(2027, 3, 8), p("8 марта цветы").date)
        assertEquals(LocalDate.of(2026, 12, 31), p("31.12 ёлка").date)
        assertEquals(LocalDate.of(2027, 1, 5), p("dentist jan 5").date)
        assertEquals(LocalDate.of(2028, 2, 29), p("29.02.2028 високосный").date)
    }

    @Test
    fun times() {
        assertEquals(t(19), p("кино в 7 вечера").time)
        assertEquals(t(10, 30), p("созвон в 10:30").time)
        assertEquals(t(9, 15), p("зарядка 9:15").time)
        assertEquals(t(12), p("обед в полдень").time)
        assertEquals(t(9), p("утром пробежка").time)
        assertEquals("пробежка", p("утром пробежка").title)
        // Time already passed today -> tomorrow.
        assertEquals(today.plusDays(1), p("в 9 будильник").date)
        assertEquals(today, p("в 18 ужин").date)
        // "в 2026" is not a time.
        assertNull(p("отчёт в 2026").time)
    }

    @Test
    fun priorities() {
        assertEquals(3, p("срочно !!!").priority)
        assertEquals(2, p("задача !!").priority)
        assertEquals(1, p("задача !низкий").priority)
        assertEquals(2, p("task !2").priority)
        assertEquals("Ура!", p("Ура!").title)
    }

    @Test
    fun repeats() {
        val daily = p("каждый день медитация")
        assertEquals("медитация", daily.title)
        assertEquals(Freq.DAILY, daily.repeat?.freq)
        assertEquals(today, daily.date)

        val weekdays = p("стендап по будням в 10")
        assertEquals("стендап", weekdays.title)
        assertEquals(RepeatRule.WEEKDAYS, weekdays.repeat?.byDay?.map { it.day })
        assertEquals(t(10), weekdays.time)

        val tueThu = p("тренировка по вторникам и четвергам")
        assertEquals(listOf(TUESDAY, THURSDAY), tueThu.repeat?.byDay?.map { it.day })
        assertEquals(LocalDate.of(2026, 9, 29), tueThu.date)

        assertEquals(listOf(MONDAY), p("every monday review").repeat?.byDay?.map { it.day })
        val biweekly = p("каждые 2 недели уборка")
        assertEquals(Freq.WEEKLY, biweekly.repeat?.freq)
        assertEquals(2, biweekly.repeat?.interval)
        assertEquals(Freq.MONTHLY, p("оплатить интернет ежемесячно").repeat?.freq)
        assertEquals(Freq.YEARLY, p("renew passport yearly").repeat?.freq)
    }

    @Test
    fun tagsWithCyrillicAndSeveralTags() {
        val r = p("купить хлеб #дом #магазин")
        assertEquals("купить хлеб", r.title)
        assertEquals(listOf("дом", "магазин"), r.tags)
    }

    @Test
    fun amountsAndPlacesAreNotDatesOrTimes() {
        val milk = p("1.5 литра молока")
        assertEquals("1.5 литра молока", milk.title)
        assertNull(milk.date)
        val door = p("Проверить в 2 подъезде домофон")
        assertEquals("Проверить в 2 подъезде домофон", door.title)
        assertNull(door.time)
        assertEquals(LocalDate.of(2026, 12, 1), p("отчёт 1.12").date)
        assertEquals(LocalDate.of(2027, 5, 1), p("к 1.5 отчёт").date)
    }

    @Test
    fun aTimeBeforeAPlaceKeepsItsMinutes() {
        val flat = p("завтра в 12:30 квартиру показать")
        assertEquals("квартиру показать", flat.title)
        assertEquals(LocalTime.of(12, 30), flat.time)
        assertEquals(LocalTime.of(10, 0), p("завтра в 10 комнату убрать").time)
        assertNull(p("собрание в 5 школе").time)
        assertEquals("Отвести сына в 3 группу", p("Отвести сына в 3 группу").title)
    }

    @Test
    fun anAmountAfterNaIsALength() {
        val gym = p("Тренировка в 23 на 1.5 часа")
        assertEquals("Тренировка", gym.title)
        assertEquals(90, gym.durationMinutes)
        assertEquals(LocalDate.of(2026, 9, 28), gym.date)
        assertEquals(LocalDate.of(2027, 1, 15), p("на 15.01 маму записать").date)
        assertEquals(LocalDate.of(2027, 5, 1), p("на 1.5 маму записать").date)
    }

    @Test
    fun aSpanWithARepeatOrATimeLimitsTheRepeat() {
        val pills = p("пить таблетки каждый день с 5 по 15 января")
        assertEquals("пить таблетки", pills.title)
        assertEquals(LocalDate.of(2027, 1, 5), pills.date)
        assertNull(pills.endDate)
        assertEquals("FREQ=DAILY;UNTIL=20270115", pills.repeat?.toRRule())
        val course = p("с 5 по 15 января в 9 утра процедуры")
        assertEquals("FREQ=DAILY;UNTIL=20270115", course.repeat?.toRRule())
        assertEquals(LocalTime.of(9, 0), course.time)
        // The 9th is a Saturday: "on weekdays" begins on Monday.
        assertEquals(LocalDate.of(2027, 1, 11), p("по будням с 9 по 15 января смена").date)
        val training = p("в субботу и воскресенье в 10 тренировка")
        assertEquals("FREQ=DAILY;UNTIL=20261004", training.repeat?.toRRule())
        assertEquals("FREQ=WEEKLY;BYDAY=SA,SU", p("каждую неделю в субботу и воскресенье в 10 бассейн").repeat?.toRRule())
    }

    @Test
    fun aWordBeforeADateGoesWithIt() {
        val gift = p("Подарок к 8 марта")
        assertEquals("Подарок", gift.title)
        assertEquals(LocalDate.of(2027, 3, 8), gift.date)
    }

    @Test
    fun spansOfDays() {
        val trip = p("Отпуск с 5 по 15 января")
        assertEquals("Отпуск", trip.title)
        assertEquals(LocalDate.of(2027, 1, 5), trip.date)
        assertEquals(LocalDate.of(2027, 1, 15), trip.endDate)
        val newYear = p("Поездка с 28 декабря по 3 января")
        assertEquals(LocalDate.of(2026, 12, 28), newYear.date)
        assertEquals(LocalDate.of(2027, 1, 3), newYear.endDate)
        val weekend = p("в субботу и воскресенье дача")
        assertEquals("дача", weekend.title)
        assertEquals(LocalDate.of(2026, 10, 3), weekend.date)
        assertEquals(LocalDate.of(2026, 10, 4), weekend.endDate)
        assertNull(p("в субботу дача").endDate)
    }

    @Test
    fun aLengthAloneCanStayInTheTitle() {
        val eggs = parser.parse("Варить яйца 10 минут", lengthNeedsTime = true)
        assertEquals("Варить яйца 10 минут", eggs.title)
        assertNull(eggs.durationMinutes)
        assertEquals(30, parser.parse("Созвон в 16 на полчаса", lengthNeedsTime = true).durationMinutes)
    }

    @Test
    fun aRepeatWhoseTimeTodayHasPassedStartsWithTheNextOne() {
        assertEquals(today.plusDays(1), p("каждый день в 8 зарядка").date)
        assertEquals(today, p("каждый день в 18 прогулка").date)
        assertEquals(LocalDate.of(2026, 10, 5), p("по понедельникам в 9 планёрка").date)
    }
}
