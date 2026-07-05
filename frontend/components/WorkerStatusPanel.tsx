import { usePolling } from "../lib/api";

interface Worker {
  id: string;
  hostname: string;
  pid: number;
  status: "online" | "draining" | "offline";
  max_concurrency: number;
  last_seen_at: string;
  started_at: string;
}

export function WorkerStatusPanel() {
  const { data, error } = usePolling<{ data: Worker[] }>("/workers", 5000);

  return (
    <div className="panel">
      <div className="panel-header">
        <span>Worker Fleet</span>
        <span>{data?.data?.filter((w) => w.status === "online").length ?? 0} online</span>
      </div>
      {error && <div className="error-banner">{error}</div>}
      {!data?.data?.length ? (
        <div className="empty-state">No workers registered yet.</div>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Host</th>
              <th>PID</th>
              <th>Status</th>
              <th>Max Concurrency</th>
              <th>Last Heartbeat</th>
              <th>Uptime</th>
            </tr>
          </thead>
          <tbody>
            {data.data.map((w) => {
              const secondsAgo = Math.round((Date.now() - new Date(w.last_seen_at).getTime()) / 1000);
              const stale = secondsAgo > 30;
              return (
                <tr key={w.id}>
                  <td style={{ fontFamily: "var(--font-sans)" }}>{w.hostname}</td>
                  <td>{w.pid}</td>
                  <td>
                    <span
                      className="badge"
                      style={{
                        color:
                          w.status === "online" && !stale
                            ? "var(--status-completed)"
                            : w.status === "draining"
                            ? "var(--status-running)"
                            : "var(--status-failed)",
                      }}
                    >
                      {stale && w.status === "online" ? "unresponsive" : w.status}
                    </span>
                  </td>
                  <td>{w.max_concurrency}</td>
                  <td>{secondsAgo}s ago</td>
                  <td>{Math.round((Date.now() - new Date(w.started_at).getTime()) / 60000)}m</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
