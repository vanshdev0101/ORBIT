import { useState } from "react";
import { usePolling, apiFetch } from "../lib/api";
import { QueueEditModal } from "./QueueEditModal";

interface Queue {
  id: string;
  name: string;
  priority: number;
  concurrency_limit: number;
  is_paused: boolean;
  queued_count: number;
  running_count: number;
  completed_count: number;
  failed_count: number;
  dead_letter_count: number;
}

export function QueueHealthPanel() {
  const { data, error, refetch } = usePolling<{ data: Queue[] }>("/queues?limit=50", 5000);
  const [editingQueue, setEditingQueue] = useState<Queue | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  async function togglePause(q: Queue) {
    await apiFetch(`/queues/${q.id}/${q.is_paused ? "resume" : "pause"}`, { method: "POST" });
    refetch();
  }

async function handleDelete(q: Queue) {
  if (!window.confirm(`Delete queue "${q.name}"? This cannot be undone.`)) return;
  setDeleteError(null);
  setDeletingId(q.id);
  try {
    await apiFetch(`/queues/${q.id}`, { method: "DELETE" });
    refetch();
  } catch (err) {
    const message = (err as Error).message;
    if (message.includes("associated job")) {
      if (window.confirm(`${message}\n\nDelete anyway?`)) {
        try {
          await apiFetch(`/queues/${q.id}?force=true`, { method: "DELETE" });
          refetch();
        } catch (err2) {
          setDeleteError((err2 as Error).message);
        }
      }
    } else {
      setDeleteError(message);
    }
  } finally {
    setDeletingId(null);
  }
}
  return (
    <div className="panel">
      <div className="panel-header">
        <span>Queue Health</span>
        <span>{data?.data?.length ?? 0} queues</span>
      </div>
      {error && <div className="error-banner">{error}</div>}
      {deleteError && <div className="error-banner">{deleteError}</div>}
      {!data?.data?.length ? (
        <div className="empty-state">No queues yet. Create one via POST /api/queues.</div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Queue</th>
              <th>Priority</th>
              <th>Concurrency</th>
              <th>Queued</th>
              <th>Running</th>
              <th>Completed</th>
              <th>Failed</th>
              <th>DLQ</th>
              <th>State</th>
              <th></th>
              <th></th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {data.data.map((q) => (
              <tr key={q.id}>
                <td style={{ fontFamily: "var(--font-sans)" }}>{q.name}</td>
                <td>{q.priority}</td>
                <td>{q.concurrency_limit}</td>
                <td>{q.queued_count ?? 0}</td>
                <td>{q.running_count ?? 0}</td>
                <td>{q.completed_count ?? 0}</td>
                <td style={{ color: q.failed_count ? "var(--status-failed)" : undefined }}>
                  {q.failed_count ?? 0}
                </td>
                <td style={{ color: q.dead_letter_count ? "var(--status-dead_letter)" : undefined }}>
                  {q.dead_letter_count ?? 0}
                </td>
                <td>{q.is_paused ? "⏸ paused" : "▶ active"}</td>
                <td>
                  <button className="btn" onClick={() => togglePause(q)}>
                    {q.is_paused ? "Resume" : "Pause"}
                  </button>
                </td>
                <td>
                  <button className="btn" onClick={() => setEditingQueue(q)}>
                    Edit
                  </button>
                </td>
                <td>
                  <button className="btn" onClick={() => handleDelete(q)} disabled={deletingId === q.id}>
                    {deletingId === q.id ? "Deleting…" : "Delete"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {editingQueue && (
        <QueueEditModal
          queue={editingQueue}
          onClose={() => setEditingQueue(null)}
          onUpdated={refetch}
        />
      )}
    </div>
  );
}