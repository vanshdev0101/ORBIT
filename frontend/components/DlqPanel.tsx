import { usePolling, apiFetch } from "../lib/api";

interface DlqEntry {
  id: string;
  job_id: string;
  final_error: string;
  total_attempts: number;
  moved_at: string;
  reprocessed_at: string | null;
}

export function DlqPanel() {
  const { data, error } = usePolling<{ data: DlqEntry[] }>("/dlq?limit=50", 6000);

  async function retry(id: string) {
    await apiFetch(`/dlq/${id}/retry`, { method: "POST" });
  }

  const pending = data?.data?.filter((d) => !d.reprocessed_at) ?? [];

  return (
    <div className="panel">
      <div className="panel-header">
        <span>Dead Letter Queue</span>
        <span>{pending.length} pending</span>
      </div>
      {error && <div className="error-banner">{error}</div>}
      {!pending.length ? (
        <div className="empty-state">No permanently failed jobs. That's a good sign.</div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Job ID</th>
              <th>Attempts</th>
              <th>Final Error</th>
              <th>Moved At</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {pending.map((d) => (
              <tr key={d.id}>
                <td>{d.job_id.slice(0, 8)}</td>
                <td>{d.total_attempts}</td>
                <td style={{ color: "var(--status-failed)", maxWidth: 320, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {d.final_error}
                </td>
                <td>{new Date(d.moved_at).toLocaleString()}</td>
                <td>
                  <button className="btn" onClick={() => retry(d.id)}>
                    Retry
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
