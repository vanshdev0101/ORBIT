import { useState } from "react";
import { usePolling } from "../lib/api";
import { StatusBadge } from "./StatusBadge";
import { CreateJobModal } from "./CreateJobModal";
import { JobDetailModal } from "./JobDetailModal";

interface Job {
  id: string;
  queue_id: string;
  job_type: string;
  status: string;
  priority: number;
  attempt: number;
  max_attempts: number;
  scheduled_for: string;
  finished_at: string | null;
  last_error: string | null;
  created_at: string;
}

const STATUS_FILTERS = ["all", "queued", "scheduled", "claimed", "running", "completed", "failed", "dead_letter"];

export function JobExplorerPanel() {
  const [status, setStatus] = useState("all");
  const [showCreate, setShowCreate] = useState(false);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const path = status === "all" ? "/jobs?limit=50" : `/jobs?limit=50&status=${status}`;
  const { data, error, refetch } = usePolling<{ data: Job[] }>(path, 4000);

  return (
    <div className="panel">
      <div className="panel-header">
        <span>Job Explorer</span>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          {STATUS_FILTERS.map((s) => (
            <button
              key={s}
              className="btn"
              style={{
                padding: "4px 9px",
                fontSize: 11,
                background: status === s ? "var(--panel-raised)" : "transparent",
                color: status === s ? "var(--accent)" : "var(--text-muted)",
              }}
              onClick={() => setStatus(s)}
            >
              {s}
            </button>
          ))}
          <button className="btn primary" style={{ padding: "4px 10px", fontSize: 11 }} onClick={() => setShowCreate(true)}>
            + Create Job
          </button>
        </div>
      </div>
      {showCreate && <CreateJobModal onClose={() => setShowCreate(false)} onCreated={refetch} />}
      {selectedJobId && (
        <JobDetailModal jobId={selectedJobId} onClose={() => setSelectedJobId(null)} onChanged={refetch} />
      )}
      {error && <div className="error-banner">{error}</div>}
      {!data?.data?.length ? (
        <div className="empty-state">No jobs match this filter.</div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Job ID</th>
              <th>Type</th>
              <th>Status</th>
              <th>Attempt</th>
              <th>Scheduled For</th>
              <th>Last Error</th>
            </tr>
          </thead>
          <tbody>
            {data.data.map((j) => (
              <tr key={j.id} onClick={() => setSelectedJobId(j.id)} style={{ cursor: "pointer" }}>
                <td>{j.id.slice(0, 8)}</td>
                <td style={{ fontFamily: "var(--font-sans)" }}>{j.job_type}</td>
                <td><StatusBadge status={j.status} /></td>
                <td>
                  {j.attempt}/{j.max_attempts}
                </td>
                <td>{new Date(j.scheduled_for).toLocaleString()}</td>
                <td style={{ color: j.last_error ? "var(--status-failed)" : "var(--text-muted)", maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {j.last_error ?? "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}