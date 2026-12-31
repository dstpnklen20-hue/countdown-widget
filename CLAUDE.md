# Tik Tak — инструкция для Claude (прочитай первой)

Android-приложение «Tik Tak» — клон TickTick, выросший из «Обратного отсчёта».
Kotlin 2.0, Jetpack Compose, Room, Flow/ViewModel, ручной DI (`AppContainer`), Glance-виджеты.
Статус на 2026-12-31: выпущен `build-74` и сайт — исправлены находки тестировщиков (BACKLOG A18).
Ранее `build-71` и сайт — перенос одной повторяющейся задачи с вопросом «эту / последующие / все» (BACKLOG A17).
Ранее `build-69` и сайт — три зоны задач в календаре, панель «Распланировать» (BACKLOG A16).
Ранее `build-67` и сайт — задача справа от списка на планшете (`ui/detail/TaskPane.kt`, от 1100 dp),
второй пояс и рабочие часы на сайте (`web/src/domain/zones.ts`). Ранее `build-65` — короткие блоки (15 минут) одной строкой посередине; ранее на сайте карточка нового события
без рывка. Ранее `build-63` (BACKLOG A15: масштаб без шлейфов, событие сразу задачей, задача из календаря в панель). Ранее `build-61` — правки по снимкам TickTick (BACKLOG A14): бледное прошедшее, шаг 5 минут,
компактная карточка сбоку, меню «⋯» задачи, значки списков, подзадачи с датой в календаре, Ctrl и Shift с мышью.
Ранее `build-57` — выгрузка событий Tik Tak в календарь телефона (Google Календарь, часы;
`data/DeviceCalendar.kt`, BACKLOG A11). Ранее `build-56` — «Копия» больше не склеивается с оригиналом при синхронизации
(`Dedupe.kt`: склеивает устройство, получившее более старую запись; полной чистки при входе нет).
Сайт целиком выпущен 2026-10-31 (`build-54`). Ранее `build-52` (Tik Tak 2.7, BACKLOG A9, пункты 55–56) — новые записи больше не теряются
при синхронизации (отметка в момент сохранения + сверка с сервером раз в сутки, `SyncEngine.pushMissing`),
календарь на планшете и сайте без колонки разделов (разделы — в меню ☰).
Ранее `build-47` (Tik Tak 2.6, BACKLOG A8, пункты 51–54) — плавное листание дней в календаре
(`GridPaging` в `TimeGrid`), задачи со временем и длительностью (`Task.durationMinutes`), «Сделать событием»
в меню задачи. Веб-версия (`web/`, BACKLOG A7) опубликована 2026-10-27 вместе с `build-50`:
https://dstpnklen20-hue.github.io/countdown-widget/ . `tasks` = `main`.
Ранее 2.5 (`build-42`): календарь как Google Календарь, часовые пояса (база v7, BACKLOG A6);
2.4 (`build-33`): события отдельно от задач (база v5), календарь
в стиле Google, виджет «Расписание», объединение дублей при синхронизации, ускорение (BACKLOG A5).
Ранее 2.3 (`build-29`): новый логотип и выбор цвета значка,
временная шкала календаря, раздел «Статистика», таймер «Стоп/Сбросить» и будильник, категории у флажка.
Ранее 2.2 (`build-24`): синхронизация через Supabase и резервная копия (база v4), панель с «Ещё»,
свои цвета виджетов, сортировка, анимации (`ui/Motion.kt`); 2.1 (`build-19`): корзина, навигация как
в TickTick, календарь «3 дня»/«Год», цвет задач, события-отсчёты. `tasks` = `main`. Что делать дальше — в [BACKLOG.md](BACKLOG.md), раздел «Следующая сессия».

## Как работать с пользователем

- Пишет и читает по-русски; не Android-разработчик.
- Хочет автономной работы: не спрашивать по каждому решению, делать правильно самому.
  Цикл на каждый шаг: сделать → собрать → тесты → проверить на эмуляторе (скриншоты) →
  коммит → push в `tasks` → дождаться зелёного CI → коротко отчитаться, что изменено и как проверить.
- Спрашивать только про то, что уходит на телефоны пользователей (релиз из `main`).

## Git и релизы

- Работа идёт в ветке `tasks`. Push в `tasks` безопасен: CI собирает только APK-артефакт.
- Push в `main` = релиз: CI публикует `build-N`, и приложения сами предлагают обновиться.
  Claude пушит в `main` только по прямому разрешению пользователя на этот релиз (2026-11-05 так и было, через вкладку терминала).
  Без него, когда этап готов к релизу, — дать пользователю команды:
  `git checkout main`, `git merge --no-ff tasks -m "…"`, `git push origin main`
  (сообщение коммита становится описанием релиза), затем проверить CI и релиз через GitHub API
  (`/repos/dstpnklen20-hue/countdown-widget/actions/runs?branch=main`, `/releases/latest`).
  После релиза вернуться на `tasks` и сделать `git merge --ff-only main`.
- `versionCode` = номер запуска CI (`github.run_number`), локальные сборки имеют код 1
  (автообновление для них отключено).
- `job_log.txt` в корне — файл пользователя, не коммитить и не удалять.

## Нельзя менять (иначе обновление не встанет или пропадут данные/виджеты)

- `applicationId = com.claudecode.countdown` и `namespace`; ключ подписи (в GitHub Secrets).
- Имена классов `MainActivity` и `widget.CountdownWidgetProvider`.
- Значок приложения (`AppIcon.kt`): цветовые варианты — `activity-alias` `.IconLight` … `.IconViolet`
  к `MainActivity`; включён ровно один вход (MainActivity = «Классика»). Алиасы НЕ удалять и не
  переименовывать (у кого-то он единственный вход в приложение). Открывать приложение только через
  `MainActivity.launchIntent()`/`openTaskIntent()`: прямой Intent на выключенную MainActivity падает.
- Имя репозитория GitHub `countdown-widget` (на него смотрит `Updater`).
- Никогда `fallbackToDestructiveMigration`; старые SharedPreferences (`countdowns_data`,
  `countdowns_widget_map`) не удалять — это резервная копия данных версии 1.x.

## Локальная среда (Windows)

- JDK 17 и Android SDK установлены в `F:\AndroidDev` (`jdk-17*`, `sdk`, AVD `tiktak` в `F:\AndroidDev\avd`).
  `local.properties`: `sdk.dir=F:/AndroidDev/sdk` (прямые слэши!). Системный JDK 26 для Gradle 8.7 не подходит.
- Сборка/тесты: задать `JAVA_HOME` на `F:\AndroidDev\jdk-17*`, затем
  `gradlew :core:test :app:testDebugUnitTest assembleDebug` (иногда полезно `lintDebug`).
  Если Bash-инструмент отказывает (сбой классификатора), то же самое работает через PowerShell.
- Эмулятор: `ANDROID_SDK_ROOT=F:/AndroidDev/sdk ANDROID_AVD_HOME=F:/AndroidDev/avd
  F:/AndroidDev/sdk/emulator/emulator.exe -avd tiktak -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect`
  (WHPX работает). В Git Bash для adb ставить `MSYS_NO_PATHCONV=1`, иначе пути `/data/...` портятся.
  `adb root` даёт `sqlite3` к `/data/data/com.claudecode.countdown/databases/tiktak.db`.
  Нажатия по тексту: `uiautomator dump` + поиск `text=`/`content-desc=` → `input tap` по центру bounds.
  `adb input text` не умеет кириллицу — проверять английскими фразами.
- Проверка обновления со старой версии: собрать коммит `375de6b` в отдельном worktree, установить,
  положить prefs старого формата, затем поставить новую сборку поверх.

## Архитектура (где что лежит)

- `core/` (чистый Kotlin, быстрые тесты): `RepeatRule` (RRULE: FREQ/INTERVAL/BYDAY/BYMONTHDAY/COUNT/UNTIL),
  `RepeatText` (описания по-русски), `QuickAddParser` (RU/EN: даты, время, повторы, `!приоритет`, `#тег`, `~список`).
- `app/.../data/db/`: `Entities.kt` (у синхронизируемых сущностей id UUID, createdAt, updatedAt, deleted),
  `Daos.kt`, `AppDatabase.kt` (версия 7), `Migrations.kt`, `DatabaseSeeder.kt` (Inbox + импорт отсчётов 1.x).
- `app/.../data/`: `TaskRepository` (единая точка записи задач; `onChanged` → виджеты и будильник),
  `HabitRepository`/`FocusRepository`, `CountdownRepository` (мост для старых View-экранов).
- `app/.../domain/`: умные списки и группировка, повторы задач, напоминания, проекция календаря, статистика привычек.
- События и задачи: одна таблица `tasks`; `isEvent` = событие (сон, обед: `startAt`..`dueAt`, без галочки, не в списках
  и матрице, `matches()`), `displayMode = COUNTDOWN` = отсчёт. Календарь берёт отрезки по дням из `calendarEntries`
  (`CalendarEntry.start/end/part`, сон через полночь — на двух днях), раскладка блоков — `layoutBlocks` (lane + depth).
  Экраны: `ui/calendar/` (`CalendarScreen` — режимы, меню ☰ со слоями, перенос; `TimeGrid` — шкала, щипок,
  перетаскивание; `MonthView`; `Schedule`; `QuickCreate` — карточка и разбор текста; `EventEditScreen`,
  `EventDetails`, `CalendarSettings`, `CalendarSearch`, `ArrangePanel` — задачи без даты,
  группы в `domain/Arrange.kt`), `EventTime` и пикеры — `ui/EventEditor.kt`.
  v6: место, календарь (`calendars`, `CalendarLayer.PERSONAL_ID`), исключения серии (`exDates`, `seriesId`,
  логика в `domain/Series.kt`: «только это / последующие / все»; у задач — так же, через
  `TaskRepository.moveOccurrence`: строка задачи всегда ближайший повтор, поэтому «только эту» двигает серию на следующий), `eventType`, `Reminder.kind` (будильник →
  `reminders/AlarmActivity`). Праздники и дни рождения — не хранятся (`domain/Holidays.kt`, id `virtual:`).
  v7: `startZone/endZone` — пояса начала и конца события (`EventTime` хранит их). Пояс всего приложения —
  `AppZone.apply()` (TimeZone.setDefault): при смене пояса телефона Android его сбрасывает, поэтому
  применяется заново в `BootReceiver`, `MainActivity.onResume` и при чтении настроек.
  Импорт/экспорт `.ics` — `data/Ics.kt`. Отметки правок — `stampAfter` (новее изменяемой версии, против
  расхождения часов телефонов).
- `app/.../ui/`: Compose-экраны (tasks, detail, calendar, matrix, focus, habits, settings), `Theme.kt`
  (мост к `ThemeManager`), `Navigation.kt` (панель: снизу на телефоне с «Ещё», колонка на планшете),
  `Motion.kt` (общие параметры анимаций — брать их, а не свои tween), `EmptyArt.kt` (картинки пустых
  списков), `Undo.kt` (общий Snackbar «Отменить»).
- `data/AppSettings.kt`: настройки приложения (StateFlow): закреплённые разделы `Tool` и лимит панели
  (`barLayout`), сортировка по спискам, картинка пустого списка. Тема — в `ThemeManager` (у виджетов
  может быть своя: `Target.WIDGETS`); после смены темы вызывать `container.refreshAllWidgets()`.
- `data/sync/`: `RowStore` (строки любой таблицы как JSON, слияние «новее побеждает»), `Backup` (файл),
  `SyncEngine` (сначала забрать с сервера по `server_updated_at` с перекрытием 60 с и слить по полям — `Merge.kt`,
  последняя версия сервера лежит в `sync_base.db`; потом отправить изменения с `updatedAt` ≥ отметки − 10 с), `Supabase.kt` (HTTP: вход/обновление токена, таблица `sync_records`), `SyncManager`
  (сессия в prefs `sync`, запуск через 4 с после записи в базу — следит сам через InvalidationTracker,
  при открытии и раз в час через WorkManager), `Dedupe.kt` (после pull объединяет копии одного и того же с разных
  устройств по содержимому; первая синхронизация версии — полная чистка). Сервер: `supabase/schema.sql`, проект `bjwpdcenqeckobvtpvwy`,
  подтверждение почты выключено. Новая синхронизируемая таблица = добавить в `SyncTable` (нужны
  `updatedAt` и `deleted`). Удалённое навсегда — через `sync.forget()`. Для проверок на эмуляторе
  на сервере заведён тестовый аккаунт `emulator-test@example.org` (пароль в репозиторий не пишем).
- `reminders/` (один точный будильник + «водяной знак» доставленного), `pomodoro/` (состояние в prefs + будильник),
  `widget/` (RemoteViews-отсчёт, Glance «Сегодня», «Расписание» и «Быстро добавить»), `BootReceiver` (перезагрузка/время/обновление).
- Всё ещё на старом View: `EditCountdownActivity`, `widget/WidgetConfigureActivity` (`SettingsActivity` удалён).

## Веб-версия (`web/`, BACKLOG A7)

- React 18 + TypeScript + Vite, даты — Luxon. Сборка/тесты: `cd web && npm ci && npm test && npm run build`;
  разработка: `npx vite --port 5173`. Публикация — GitHub Pages из `main` (`.github/workflows/web.yml`);
  изменения только в `web/` и `*.md` не запускают сборку APK (paths-ignore в `build-apk.yml`).
- Данные — та же таблица Supabase `sync_records` прямо из браузера (`data/supabase.ts`, `data/store.ts`:
  pull по `server_updated_at` с перекрытием 60 с, слияние «новее updatedAt побеждает», правки уходят сразу,
  копия и неотправленное — в IndexedDB). Каждая запись — полная строка таблицы приложения: телефон
  заменяет строку целиком (`RowStore.merge`), поэтому правки начинаются с хранимой строки, новые — с `blank`
  в `data/model.ts`. **Новая колонка в приложении = добавить её в `model.ts` (тип и `blank`).**
- Две правки одной записи сливаются по полям (`data/merge.ts` ↔ `data/sync/Merge.kt` в приложении): у неотправленной правки
  хранится `base` — версия до неё. Даты, повтор и пояса берутся вместе с одной стороны. Неотправленное сразу пишется
  в журнал localStorage (IndexedDB не успевает при перезагрузке).
- «Отменить» возвращает только поля, которые меняло действие (`undoOf`); созданное действием убирается `takeBack`:
  `deleted = 1, createdAt = 0` — такие записи не показывать в корзине (`inTrash`). Id выполненной копии повтора —
  `nameUuid("done:<id>:<dueAt>")`, одинаковый на всех устройствах.
- Окна и меню: `useEscape` (Esc закрывает верхнее), поля даты и времени — `DateField`/`TimeField` из `ui/common.tsx`
  (обычный `input` отдаёт пустое значение посреди набора). «Назад» — `ui/back.ts`, таймер — `ui/focusTimer.ts` (вне экрана).
- Списки берут задачи через `listRows`/`withHome` (`domain/tasks.ts`): подзадачи со сроком и задачи удалённых списков.
- Правки ставят `stampAfter` (как в приложении); «Входящие» и «Личное» сайт создаёт, только если их нет,
  с отметкой 0 (`Actions.ensureBasics`, как `DatabaseSeeder`).
- Правило повтора и `exDates` хранятся по дню КОНЦА записи (смена Пн 23:00–Вт 01:00 — `BYDAY=TU`); наружу (`.ics`, календарь
  телефона) уходят по дню начала (`movedRule`). Одинаковый `updatedAt` ещё не значит одну и ту же версию — сверять `sameRow`.
- Ядро перенесено с тестами слово в слово: `web/src/core` ↔ `core/` (RepeatRule, RepeatText, QuickAddParser),
  `web/src/domain` ↔ `domain/` (SmartLists, Repeats, CalendarProjection, Timeline, Habits). Меняя одно — менять другое.
- Умеет почти всё, что телефон (BACKLOG A7, 2026-10-30): серии «только это / последующие / все»
  (`domain/series.ts`), календарь с перетаскиванием и слоями, `.ics` (`data/ics.ts`), поиск, статистика,
  Канбан и папки, напоминания во вкладке (`ui/TabReminders.ts`), офлайн (`public/sw.js`, только в сборке).
  Нет: виджетов, будильников, напоминаний при закрытом сайте (нужен Web Push с сервером).
- Календарь: `ui/CalendarView.tsx` (виды, меню блока), `ui/TimeGrid.tsx` (сетка: колонки `DayColumn` под `memo`, перенос,
  черновик нового события с id `virtual:preview`), `ui/ArrangePanel.tsx` (панель «Распланировать»). Перетаскивание задач —
  тип `TASK_DRAG`. Открывается всегда на сегодня (неделю не запоминать: так выглядело как сдвиг дат).
  Задача и событие в календаре открываются в `ui/EntryCard.tsx` (рядом с блоком); в списках задача — та же вёрстка в панели `.detail`.
- `Store.version` меняется только с данными (от него зависят useMemo); состояние синхронизации — `useSyncStatus`.
- Подзадачи с датой в календаре: `calendarRows` (`domain/calendar.ts`) ↔ `TaskDao.observeDatedSubtasks` — менять вместе.
  Значок списка — эмодзи в начале `name` (`domain/listIcon.ts` ↔ `domain/ListIcon.kt`), отдельной колонки нет.
- Store: `index(kind, field)` — живые строки по полю (taskId, parentId), кэшируются до следующей правки;
  строки списков (`TaskRow`) получают готовые props (`rowProps`), чтобы перерисовывалась только изменённая.
- Проверка без живого сервера: `VITE_SUPABASE_URL=http://localhost:54321` + поддельный Supabase
  (скрипт в scratchpad сессии не сохраняется: http-сервер с /auth/v1/token и /rest/v1/sync_records, как в mcp/test).
- Проверка в браузере: headless Chrome через DevTools-протокол (скрипт-помощник в scratchpad прошлой сессии
  не сохраняется — проще написать заново); тестовый аккаунт сайта `web-test@example.org` (пароль не в репозитории).
  Эмулятор сейчас вошёл в этот же аккаунт.

## Коннектор для Claude (`mcp/`, BACKLOG A10)

- Локальный MCP-сервер (stdio): Claude работает с задачами и событиями аккаунта. TypeScript, сборка esbuild
  в один файл `mcp/dist/tiktak-mcp.mjs` вместе с кодом сайта (`web/src/core`, `domain`, `data/actions.ts`,
  `model.ts`, `supabase.ts`) — правки там сразу касаются и коннектора. Сборка/тесты:
  `cd mcp && npm ci && npm run build && npm test` (тест — поддельный Supabase в памяти + MCP-клиент).
- Запись — только через `Actions` сайта (он принимает интерфейс `Rows` из `store.ts`; у коннектора свой
  `NodeStore`). Каждый вызов инструмента: pull → действие → push до ответа.
- Вход: `node mcp/dist/tiktak-mcp.mjs login` в терминале (пароль вводит пользователь, хранятся только
  токены в `%APPDATA%\tiktak-mcp\session.json`, путь меняет `TIKTAK_SESSION_FILE`). Claude не вводит пароли
  на рабочем сервере — проверка на настоящем аккаунте делается руками пользователя.
- В stdout в режиме сервера писать нельзя (там протокол), только `console.error`.

## Изменение схемы БД

Поднять `version`, собрать (`kspDebugKotlin`) → появится `app/schemas/.../N.json`; скопировать оттуда
`createSql` в новый `Migration` в `Migrations.kt`, добавить в `ALL_MIGRATIONS`; дополнить `MigrationTest`
(он строит настоящую базу старой версии из json-схемы и открывает её Room — проверено, что ловит ошибки).
Проверить на эмуляторе обновление поверх установленной версии.

## Грабли, на которые уже наступали

- Glance: данные наблюдать через Flow ВНУТРИ `provideContent`, иначе `update()` не обновит живую сессию.
- После обновления APK Glance-виджеты висят на загрузке — `BootReceiver` на `MY_PACKAGE_REPLACED` вызывает `redrawWidgets()`.
- `FocusRequester.requestFocus()` в `ModalBottomSheet`/диалоге — только после `awaitFrame()` и в `runCatching`.
- `LazyRow` держит позицию по ключу видимого элемента: вставка слева уходит за экран.
- Robolectric не видит assets из `test` — поэтому свой `MigrationTest` вместо `MigrationTestHelper`.
- Debug-сборка (её и публикует CI) не debuggable (`isDebuggable = false`, иначе Compose тормозит) и
  полностью оптимизируется R8 с `-dontobfuscate`; при рефлексии добавить keep-правила и прогнать все экраны.
- Зависимости закреплены под compileSdk 34 (AGP 8.5.2); обновление библиотек потребует compileSdk 35.
- `SharedPreferences.commit()` в сидере и планировщике намеренный (флаги должны записаться синхронно).
- `MainActivity` — `adjustResize` без edge-to-edge: `imePadding()` ничего не делает, клавиатуру ловит
  `rememberKeyboardOpen()` (нижняя панель прячется при наборе).
- Жест в `pointerInput(Unit)` видит старые значения: ключевать по тому, от чего он зависит (вид календаря).
- Пустой коммит не запускает сборку APK (paths-ignore). Случайно упавший тест на сервере — кнопка «Re-run failed jobs» в GitHub (2026-12-15: сборка 65 упала на тестах, повтор прошёл; какой тест — не выяснено, локально 6 из 6 проходят).
- Цель перетаскивания (`dragAndDropTarget`) ловит и там, где её не видно (обрезана или уехала под соседа): в `TimeGrid` она одна
  на видимую сетку, а не на колонку дня.
- Автотест на эмуляторе перетаскивания: `input motionevent DOWN … sleep 1 … MOVE … UP` в одной `adb shell`.

## Бэклог

Весь список дел — в [BACKLOG.md](BACKLOG.md): идеи пользователя (главный приоритет, пункты с ❓ сначала
уточнить) и технические доработки. Новые идеи пользователя добавлять туда же, отмечать сделанное.
