import { useEffect, useState } from "react";
import { apiFetch } from "../lib/api";
import { StatusBadge } from "./StatusBadge";

interface Execution {
  id: string;
  attempt_number: number;
  worker_id: string | null;
  status: string;
  duration_ms: number | null;
  error_message: string | null;
}

interface Log {
  id: number;
  level: string;
  message: string;
  created_at: string;
}

interface JobDetail {
  id: string;
  job_type: string;
  status: string;
  attempt: number;
  max_attempts: number;
  payload: unknown;
  result: unknown;
  last_error: string | null;
  scheduled_for: string;
  created_at: string;
  executions: Execution[];
  logs: Log[];
}

const LOG_COLORS: Record<string, string> = {
  debug: "var(--text-muted)",
  info: "var(--text)",
  warn: "var(--status-running)",
  error: "var(--status-failed)",
};

export function JobDetailModal({ jobId, onClose, onChanged }: { jobId: string; onClose: () => void; onChanged: () => void }) {
  const [job, setJob] = useState<JobDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  function load() {
    apiFetch(`/jobs/${jobId}`).then(setJob).catch((e) => setError(e.message));
  }
  useEffect(load, [jobId]);

  async function handleCancel() {
    setCancelling(true);
    try {
      await apiFetch(`/jobs/${jobId}/cancel`, { method: "POST" });
      onChanged();
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCancelling(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <span>Job Detail — {jobId.slice(0, 8)}</span>
          {job && <StatusBadge status={job.status} />}
        </div>
        <div className="modal-body">
          {error && <div className="error-banner">{error}</div>}
          {!job ? (
            <div className="empty-state">Loading…</div>
          ) : (
            <>
              <div className="detail-row">
                <span>Type</span>
                <span style={{ fontFamily: "var(--font-sans)" }}>{job.job_type}</span>
              </div>
              <div className="detail-row">
                <span>Attempts</span>
                <span>{job.attempt}/{job.max_attempts}</span>
              </div>
              <div className="detail-row">
                <span>Scheduled For</span>
                <span>{new Date(job.scheduled_for).toLocaleString()}</span>
              </div>

              <label>Payload</label>
              <pre className="code-block">{JSON.stringify(job.payload, null, 2)}</pre>

              {job.result != null && (
                <>
                  <label>Result</label>
                  <pre className="code-block">{JSON.stringify(job.result, null, 2)}</pre>
                </>
              )}

              <label>Execution History</label>
              {!job.executions.length ? (
                <div className="empty-state" style={{ padding: "12px 0" }}>No attempts recorded yet.</div>
              ) : (
                <div className="exec-list">
                  {job.executions.map((ex) => (
                    <div key={ex.id} className="exec-row">
                      <span>#{ex.attempt_number}</span>
                      <StatusBadge status={ex.status} />
                      <span>{ex.worker_id ? ex.worker_id.slice(0, 8) : "—"}</span>
                      <span>{ex.duration_ms != null ? `${ex.duration_ms}ms` : "—"}</span>
                      <span style={{ color: "var(--status-failed)", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {ex.error_message ?? ""}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <label>Logs</label>
              {!job.logs.length ? (
                <div className="empty-state" style={{ padding: "12px 0" }}>No logs recorded for this job.</div>
              ) : (
                <div className="log-console">
                  {job.logs.map((l) => (
                    <div key={l.id} style={{ color: LOG_COLORS[l.level] ?? "var(--text)" }}>
                      [{l.level}] {l.message}
                    </div>
                  ))}
                </div>
              )}

              {(job.status === "queued" || job.status === "scheduled") && (
                <div className="modal-actions">
                  <button className="btn" onClick={handleCancel} disabled={cancelling}>
                    {cancelling ? "Cancelling…" : "Cancel Job"}
                  </button>
                </div>
              )}
            </>
          )}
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
          width: 520px;
          max-height: 88vh;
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
          font-size: 13px;
        }
        .detail-row {
          display: flex;
          justify-content: space-between;
          padding: 4px 0;
          border-bottom: 1px solid var(--border);
        }
        .detail-row span:first-child {
          color: var(--text-muted);
        }
        .modal-body label {
          font-size: 12px;
          color: var(--text-muted);
          margin-top: 12px;
          margin-bottom: 4px;
        }
        .code-block {
          background: var(--panel-raised);
          border: 1px solid var(--border);
          border-radius: 6px;
          padding: 10px;
          font-family: var(--font-mono);
          font-size: 12px;
          max-height: 160px;
          overflow: auto;
          margin: 0;
        }
        .exec-list {
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .exec-row {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 6px 8px;
          background: var(--panel-raised);
          border-radius: 6px;
          font-family: var(--font-mono);
          font-size: 12px;
        }
        .log-console {
          background: var(--panel-raised);
          border: 1px solid var(--border);
          border-radius: 6px;
          padding: 10px;
          font-family: var(--font-mono);
          font-size: 12px;
          max-height: 160px;
          overflow: auto;
        }
        .modal-actions {
          display: flex;
          justify-content: flex-end;
          margin-top: 16px;
        }
      `}</style>
    </div>
  );
}