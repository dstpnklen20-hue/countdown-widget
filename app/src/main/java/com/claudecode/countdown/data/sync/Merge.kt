package com.claudecode.countdown.data.sync

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONObject

/**
 * The last version of every row the server is known to have. It tells what this device changed since
 * then, so an edit made meanwhile on another device can be merged with it field by field.
 */
interface SyncBase {
    fun get(table: SyncTable, id: String): JSONObject?
    fun put(table: SyncTable, rows: List<JSONObject>)
    /** Adds rows it has nothing about. */
    fun fill(table: SyncTable, rows: List<JSONObject>)
    fun remove(table: SyncTable, ids: Collection<String>)
    fun clear()
}

/** For tests, and a stand-in where nothing has to outlive the process. */
class MemoryBase : SyncBase {
    private val rows = HashMap<Pair<SyncTable, String>, String>()
    override fun get(table: SyncTable, id: String) = rows[table to id]?.let(::JSONObject)
    override fun put(table: SyncTable, rows: List<JSONObject>) { for (r in rows) this.rows[table to table.idOf(r)] = r.toString() }
    override fun fill(table: SyncTable, rows: List<JSONObject>) { for (r in rows) this.rows.getOrPut(table to table.idOf(r)) { r.toString() } }
    override fun remove(table: SyncTable, ids: Collection<String>) { for (id in ids) rows.remove(table to id) }
    override fun clear() = rows.clear()
}

/**
 * [SyncBase] in a small database of its own: it is a cache the sync can do without (then the newer
 * row wins as a whole), so it stays out of the app's schema and its migrations.
 */
class StoredBase(context: Context) : SQLiteOpenHelper(context, "sync_base.db", null, 1), SyncBase {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE base (kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (kind, id))")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit

    override fun get(table: SyncTable, id: String): JSONObject? =
        readableDatabase.rawQuery("SELECT data FROM base WHERE kind = ? AND id = ?", arrayOf(table.table, id)).use { c ->
            if (c.moveToFirst()) JSONObject(c.getString(0)) else null
        }

    override fun put(table: SyncTable, rows: List<JSONObject>) = write(table, rows, SQLiteDatabase.CONFLICT_REPLACE)
    override fun fill(table: SyncTable, rows: List<JSONObject>) = write(table, rows, SQLiteDatabase.CONFLICT_IGNORE)

    private fun write(table: SyncTable, rows: List<JSONObject>, conflict: Int) {
        if (rows.isEmpty()) return
        inTransaction { db ->
            for (r in rows) {
                val v = ContentValues().apply { put("kind", table.table); put("id", table.idOf(r)); put("data", r.toString()) }
                db.insertWithOnConflict("base", null, v, conflict)
            }
        }
    }

    override fun remove(table: SyncTable, ids: Collection<String>) {
        if (ids.isEmpty()) return
        inTransaction { db -> for (id in ids) db.delete("base", "kind = ? AND id = ?", arrayOf(table.table, id)) }
    }

    override fun clear() {
        writableDatabase.delete("base", null, null)
    }

    private fun inTransaction(block: (SQLiteDatabase) -> Unit) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            block(db)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }
}

/** Columns that only make sense together: they are taken from one side as a whole. */
private val TOGETHER = listOf(
    listOf("startAt", "dueAt", "isAllDay", "timeZone", "startZone", "endZone", "repeatRule", "repeatFrom", "exDates"),
    listOf("status", "completedAt"),
    listOf("listId", "sectionId"),
)

/** Columns about the row itself, not its contents. */
private val OWN = setOf("id", "createdAt", "updatedAt")

/** The value of a column however it was written: 1 and true, null and missing are the same. */
private fun JSONObject.value(name: String): Any? = when (val v = opt(name)) {
    null, JSONObject.NULL -> null
    is Boolean -> if (v) 1L else 0L
    is Double, is Float -> (v as Number).toDouble().let { if (it % 1.0 == 0.0) it.toLong() else it }
    is Number -> v.toLong()
    else -> v
}

private fun differs(a: JSONObject, b: JSONObject, name: String) = a.value(name) != b.value(name)

/**
 * One row edited in two places at once: [local] is this device's edit of [base], [remote] is what
 * another device made of the same version. What only one side changed is kept from that side; what
 * both changed is taken from the newer one. Two counts of a habit on a day add up ([goal]: not past
 * it when neither side is, so two ticks of one habit stay one). [updatedAt] is the merged row's stamp.
 * The site has the same in web/src/data/merge.ts.
 */
fun mergeRows(table: SyncTable, base: JSONObject, local: JSONObject, remote: JSONObject, updatedAt: Long, goal: Long = 0): JSONObject {
    val localNewer = local.optLong("updatedAt") >= remote.optLong("updatedAt")
    val out = JSONObject(remote.toString())
    val done = HashSet<String>()
    for (name in (remote.keys().asSequence() + local.keys().asSequence()).toSet()) {
        if (name in OWN || name in done) continue
        val together = TOGETHER.firstOrNull { name in it } ?: listOf(name)
        done += together
        if (together.none { differs(local, base, it) }) continue
        val theirs = together.any { differs(remote, base, it) }
        if (table == SyncTable.CHECKINS && name == "count" && theirs) {
            val (b, l, r) = listOf(base, local, remote).map { it.optLong("count") }
            out.put("count", minOf(l + r - b, maxOf(goal, l, r)).coerceAtLeast(0))
            continue
        }
        if (theirs && !localNewer) continue
        for (c in together) if (local.has(c)) out.put(c, local.get(c))
    }
    return out.put("updatedAt", updatedAt)
}

/** Whether the rows say the same thing, their stamps aside. */
fun sameRow(a: JSONObject, b: JSONObject): Boolean =
    (a.keys().asSequence() + b.keys().asSequence()).all { it == "updatedAt" || !differs(a, b, it) }
