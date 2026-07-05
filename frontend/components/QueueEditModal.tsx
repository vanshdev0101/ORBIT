import { useState } from "react";
import { apiFetch } from "../lib/api";

interface Queue {
  id: string;
  name: string;
  priority: number;
  concurrency_limit: number;
}

interface Props {
  queue: Queue;
  onClose: () => void;
  onUpdated: () => void;
}

export function QueueEditModal({ queue, onClose, onUpdated }: Props) {
  const [priority, setPriority] = useState(queue.priority);
  const [concurrencyLimit, setConcurrencyLimit] = useState(queue.concurrency_limit);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit() {
    setError(null);
    setSubmitting(true);
    try {
      await apiFetch(`/queues/${queue.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          priority,
          concurrencyLimit,
        }),
      });
      onUpdated();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <span>Edit Queue — {queue.name}</span>
        </div>
        <div className="modal-body">
          {error && <div className="error-banner">{error}</div>}

          <div className="modal-row">
            <div>
              <label>Priority</label>
              <input type="number" value={priority} onChange={(e) => setPriority(+e.target.value)} />
            </div>
            <div>
              <label>Concurrency Limit</label>
              <input
                type="number"
                min={1}
                value={concurrencyLimit}
                onChange={(e) => setConcurrencyLimit(+e.target.value)}
              />
            </div>
          </div>

          <div className="modal-actions">
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <button className="btn primary" onClick={handleSubmit} disabled={submitting}>
              {submitting ? "Saving…" : "Save Changes"}
            </button>
          </div>
        </div>
      </div>

      <style jsx>{`
        .modal-overlay {
          position: fixed;
          inset: 0;
          background: rgba(0, 0, 0, 0.4);
          display: flex;
          align-items: center;
          justify-content: center;
          z-index: 50;
        }
        .modal-card {
          width: 380px;
          max-height: 90vh;
          overflow-y: auto;
          background: var(--panel);
          border: 1px solid var(--border);
          border-radius: 8px;
        }
        .modal-body {
          padding: 16px;
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .modal-body label {
          font-size: 12px;
          color: var(--text-muted);
          margin-top: 10px;
          margin-bottom: 4px;
        }
        .modal-body input {
          width: 100%;
          padding: 7px 10px;
          border-radius: 6px;
          border: 1px solid var(--border);
          background: var(--panel-raised);
          color: var(--text);
          font-size: 13px;
          font-family: var(--font-sans);
        }
        .modal-row {
          display: flex;
          gap: 10px;
        }
        .modal-row > div {
          flex: 1;
        }
        .modal-actions {
          display: flex;
          justify-content: flex-end;
          gap: 8px;
          margin-top: 16px;
        }
      `}</style>
    </div>
  );
}