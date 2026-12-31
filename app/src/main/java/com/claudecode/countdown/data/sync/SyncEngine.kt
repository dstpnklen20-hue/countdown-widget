package com.claudecode.countdown.data.sync

import org.json.JSONObject
import java.time.Duration
import java.time.Instant

/** One record on the server. [serverAt] is when the server stored it; pulls go in that order. */
data class RemoteRecord(
    val kind: String,
    val id: String,
    val updatedAt: Long,
    val deleted: Boolean,
    val data: JSONObject,
    val serverAt: Instant? = null,
)

/** Which version of a record the server has, for [SyncEngine.run] with `reconcile`. */
data class RemoteStamp(val kind: String, val id: String, val updatedAt: Long)

/** The server side of sync; [SupabaseApi] talks to Supabase, tests use an in-memory fake. */
interface SyncApi {
    /** Stores records; the server keeps an existing record when it is as new or newer. */
    suspend fun upsert(records: List<RemoteRecord>)

    /** Removes records for good (tasks purged from the trash, check-ins that lost a merge). */
    suspend fun delete(kind: String, ids: List<String>)

    /** Records stored after [since] (all when null), oldest first, at most [limit]. */
    suspend fun pull(since: Instant?, limit: Int): List<RemoteRecord>

    /** Key and version of every record of the account (no data, so it stays small). */
    suspend fun stamps(): List<RemoteStamp>
}

/** What a device remembers between runs. */
interface SyncMarks {
    /** Device time before the last successful push: rows written since then go next time. */
    var pushedUpTo: Long
    /** Server time of the newest record pulled so far. */
    var pulledUpTo: Instant?
    /** "table|id" of records to remove from the server. */
    var pendingDeletes: Set<String>
    /** Whether [SyncBase] knows every row: devices that synced before it existed fill it once. */
    var baseFilled: Boolean
}

/**
 * One sync run: pull what others changed and merge it with what changed here (field by field, see
 * [mergeRows]), then push. Pulling comes first: a push replaces the server's row as a whole, so it
 * must already hold the other side's edit. Safe to repeat: every step is idempotent.
 */
class SyncEngine(
    private val store: RowStore,
    private val api: SyncApi,
    private val marks: SyncMarks,
    private val clock: () -> Long = System::currentTimeMillis,
    private val base: SyncBase = MemoryBase(),
) {
    companion object {
        private const val BATCH = 500
        const val PAGE = 1000
        private const val PUSH_MARGIN_MS = 10_000L
        /** Records committed slightly out of order are caught by re-reading this much. */
        private val OVERLAP: Duration = Duration.ofSeconds(60)
    }

    /**
     * Returns how many records changed on this device. Copies of one thing made on two devices
     * are merged after the pull (see [Deduplicator]); [dedupeAll] merges every such group, not
     * only those with a newly arrived row. [reconcile] also compares every row with the server's
     * version and sends what the server lacks (see [pushMissing]). [onArrived] is called once the rows
     * of other devices are stored here, even if sending ours fails afterwards.
     */
    suspend fun run(dedupeAll: Boolean = false, reconcile: Boolean = false, onArrived: suspend () -> Unit = {}): Int {
        // Rows removed for good here must not come back with the pull.
        pushDeletes()
        var changed = 0
        try {
            val pulled = pull { changed += it }
            if (pulled.superseded.isNotEmpty()) {
                marks.pendingDeletes = marks.pendingDeletes + pulled.superseded.map { "${it.table.table}|${it.id}" }
            }
            changed += store.dedupe(if (dedupeAll) null else pulled.arrived, clock)
        } finally {
            if (changed > 0) onArrived()
        }
        pushDeletes()
        push()
        if (reconcile) pushMissing()
        return changed
    }

    fun forget(table: SyncTable, ids: Collection<String>) {
        if (ids.isNotEmpty()) marks.pendingDeletes = marks.pendingDeletes + ids.map { "${table.table}|$it" }
    }

    private suspend fun push() {
        // Captured before reading, so a row edited during the push goes again next time.
        val mark = clock()
        val since = marks.pushedUpTo
        for (table in SyncTable.entries) {
            val records = store.changedSince(table, since).map { table.record(it) }
            for (chunk in records.chunked(BATCH)) send(table, chunk)
            // Everything written before this run is on the server now, in this version or a newer one.
            if (!marks.baseFilled) base.fill(table, store.all(table).filter { it.optLong("updatedAt") < mark })
        }
        marks.baseFilled = true
        pushDeletes()
        // A write stamped just before the mark may commit just after the read above: the margin
        // sends such rows again next time (the server ignores versions it already has).
        marks.pushedUpTo = mark - PUSH_MARGIN_MS
    }

    private suspend fun send(table: SyncTable, records: List<RemoteRecord>) {
        base.sending(table, records.map { it.data })
        api.upsert(records)
        base.put(table, records.map { it.data })
    }

    /**
     * A safety net for rows a push skipped (a row stamped long before it was written, as new events
     * were until 2.7): sends every row the server has an older version of, or none at all. A deleted
     * row missing on the server was removed for good on another device, so it stays away.
     */
    private suspend fun pushMissing() {
        val server = api.stamps().associate { (it.kind to it.id) to it.updatedAt }
        for (table in SyncTable.entries) {
            val records = store.all(table).filter { row ->
                val known = server[table.table to table.idOf(row)]
                if (known == null) row.optLong("deleted") == 0L else row.optLong("updatedAt") > known
            }.map { table.record(it) }
            for (chunk in records.chunked(BATCH)) send(table, chunk)
        }
    }

    private fun SyncTable.record(row: JSONObject) = RemoteRecord(
        kind = table,
        id = idOf(row),
        updatedAt = row.optLong("updatedAt"),
        deleted = row.optLong("deleted") != 0L,
        data = row,
    )

    private suspend fun pushDeletes() {
        val pending = marks.pendingDeletes
        if (pending.isEmpty()) return
        for ((kind, keys) in pending.groupBy { it.substringBefore('|') }) {
            for (chunk in keys.map { it.substringAfter('|') }.chunked(100)) {
                api.delete(kind, chunk)
                SyncTable.byTable(kind)?.let { base.remove(it, chunk) }
            }
        }
        marks.pendingDeletes = marks.pendingDeletes - pending
    }

    private class Pulled(val superseded: List<Superseded>, val arrived: Map<SyncTable, Set<String>>)

    /** [onStored] gets how many rows each part of the pull changed here. */
    private suspend fun pull(onStored: (Int) -> Unit): Pulled {
        var since = marks.pulledUpTo?.minus(OVERLAP)
        var newest = marks.pulledUpTo
        val superseded = mutableListOf<Superseded>()
        val arrived = HashMap<SyncTable, MutableSet<String>>()
        while (true) {
            val page = api.pull(since, PAGE)
            val byTable = page.groupBy { SyncTable.byTable(it.kind) }
            // Parents before children, in the order the tables are declared.
            for (table in SyncTable.entries) {
                val rows = byTable[table] ?: continue
                val result = store.merge(table, rows.map { it.data }, base, clock)
                onStored(result.changed)
                superseded += result.superseded
                arrived.getOrPut(table) { HashSet() } += result.arrived
            }
            page.lastOrNull()?.serverAt?.let { last ->
                since = last
                if (newest == null || last > newest) newest = last
            }
            if (page.size < PAGE) break
        }
        marks.pulledUpTo = newest
        return Pulled(superseded, arrived)
    }
}
