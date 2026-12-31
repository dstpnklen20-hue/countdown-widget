import { useData, useToday } from "./context";
import { Empty } from "./common";
import { formatDay } from "./format";
import { Icon } from "./icons";
import { localDateOf } from "../domain/dates";
import { plural } from "../core/repeatText";
import { INBOX_ID, inTrash, type Task } from "../data/model";

/** Deleted tasks and events; subtasks only while their parent is alive (they come back with it). */
export function TrashView({ onBack }: { onBack: () => void }) {
  const { store, actions, toast } = useData();
  const today = useToday();
  const deleted = store.all("tasks").filter((t) => inTrash(t) && !(t.parentId && store.get("tasks", t.parentId)?.deleted))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const emptyTrash = async () => {
    if (!confirm(`Удалить навсегда ${deleted.length} ${plural(deleted.length, "запись", "записи", "записей")}? Это не отменить.`)) return;
    await actions.purge(deleted);
    toast({ text: "Корзина очищена" });
  };
  const restore = (t: Task) => {
    const list = store.get("task_lists", t.listId);
    actions.restore(t);
    const moved = !t.isEvent && t.listId !== INBOX_ID && (!list || list.deleted) ? " во «Входящие»: её списка больше нет" : "";
    toast({ text: `${t.isEvent ? "Событие" : "Задача"} «${t.title}» ${t.isEvent ? "восстановлено" : "восстановлена"}${moved}` });
  };
  return (
    <>
      <div className="main-head">
        <button className="icon-btn" aria-label="Назад" onClick={onBack}><Icon name="back" /></button>
        <h1>Корзина</h1>
        <div className="spacer" />
        {deleted.length > 0 && <button className="btn danger" onClick={() => void emptyTrash()}>Очистить</button>}
      </div>
      <div className="main-body">
        <p className="muted small">Удалённое хранится здесь 30 дней (так же, как в приложении).</p>
        {!deleted.length && <Empty emoji="🗑️" text="Корзина пуста" />}
        {deleted.map((t) => (
          <div key={t.id} className="task-row" style={{ cursor: "default" }}>
            <Icon name={t.isEvent ? "event" : "tasks"} size={18} color="var(--faint)" />
            <span className="title">{t.title || "(без названия)"}</span>
            <span className="meta">удалено {formatDay(localDateOf(t.updatedAt), today).toLowerCase()}</span>
            <button className="btn ghost" onClick={() => restore(t)}>
              <Icon name="restore" size={16} />Вернуть
            </button>
            <button className="icon-btn" title="Удалить навсегда" aria-label="Удалить навсегда"
              onClick={() => confirm(`Удалить «${t.title}» навсегда?`) && void actions.purge([t])}><Icon name="close" size={18} /></button>
          </div>
        ))}
      </div>
    </>
  );
}
