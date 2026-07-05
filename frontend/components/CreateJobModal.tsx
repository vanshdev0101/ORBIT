import { useState, useEffect } from "react";
import { apiFetch } from "../lib/api";

interface Props {
  onClose: () => void;
  onCreated: () => void;
}

export function CreateJobModal({ onClose, onCreated }: Props) {
  const [queues, setQueues] = useState<{ id: string; name: string }[]>([]);
  const [queueId, setQueueId] = useState("");
  const [jobType, setJobType] = useState("");
  const [payload, setPayload] = useState("{}");
  const [priority, setPriority] = useState(0);
  const [useQueueDefault, setUseQueueDefault] = useState(true);
  const [maxAttempts, setMaxAttempts] = useState(3);
  const [timeoutMs, setTimeoutMs] = useState(300000);
  const [runAt, setRunAt] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    apiFetch("/queues?limit=100").then((r) => {
      setQueues(r.data);
      if (r.data[0]) setQueueId(r.data[0].id);
    });
  }, []);

  async function handleSubmit() {
    setError(null);
    let parsedPayload;
    try {
      parsedPayload = JSON.parse(payload);
    } catch {
      setError("Payload must be valid JSON");
      return;
    }
    setSubmitting(true);
    try {
      const projectId = localStorage.getItem("projectId");
      await apiFetch("/jobs", {
        method: "POST",
        body: JSON.stringify({
          projectId,
          queueId,
          jobType,
          payload: parsedPayload,
          priority,
          ...(useQueueDefault ? {} : { maxAttempts }),
          timeoutMs,
          ...(runAt ? { runAt: new Date(runAt).toISOString() } : {}),
        }),
      });
      onCreated();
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
          <span>Create Job</span>
        </div>
        <div className="modal-body">
          {error && <div className="error-banner">{error}</div>}

          <label>Queue</label>
          <select value={queueId} onChange={(e) => setQueueId(e.target.value)}>
            {queues.map((q) => (
              <option key={q.id} value={q.id}>
                {q.name}
              </option>
            ))}
          </select>

          <label>Job Type</label>
          <input value={jobType} onChange={(e) => setJobType(e.target.value)} placeholder="email.send" />

          <label>Payload (JSON)</label>
          <textarea value={payload} onChange={(e) => setPayload(e.target.value)} rows={4} />

          <div className="modal-row">
            <div>
              <label>Priority</label>
              <input type="number" value={priority} onChange={(e) => setPriority(+e.target.value)} />
            </div>
            <div>
              <label>Max Attempts</label>
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, marginTop: 0 }}>
                <input
                  type="checkbox"
                  checked={useQueueDefault}
                  onChange={(e) => setUseQueueDefault(e.target.checked)}
                  style={{ width: "auto" }}
                />
                Use queue default
              </label>
              {!useQueueDefault && (
                <input type="number" value={maxAttempts} onChange={(e) => setMaxAttempts(+e.target.value)} />
              )}
            </div>
            <div>
              <label>Timeout (ms)</label>
              <input type="number" value={timeoutMs} onChange={(e) => setTimeoutMs(+e.target.value)} />
            </div>
          </div>

          <label>Run At (optional — leave blank to run immediately)</label>
          <input type="datetime-local" value={runAt} onChange={(e) => setRunAt(e.target.value)} />

          <div className="modal-actions">
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <button className="btn primary" onClick={handleSubmit} disabled={submitting || !queueId || !jobType}>
              {submitting ? "Creating…" : "Create Job"}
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
          width: 420px;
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
        .modal-body input,
        .modal-body select,
        .modal-body textarea {
          width: 100%;
          padding: 7px 10px;
          border-radius: 6px;
          border: 1px solid var(--border);
          background: var(--panel-raised);
          color: var(--text);
          font-size: 13px;
          font-family: var(--font-sans);
        }
        .modal-body textarea {
          font-family: var(--font-mono);
          resize: vertical;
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