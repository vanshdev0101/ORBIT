import { useState, useEffect } from "react";
import { useRouter } from "next/router";
import Head from "next/head";
import { usePolling, getCurrentUser, ensureDefaultProject, logout } from "../lib/api";
import { QueueHealthPanel } from "../components/QueueHealthPanel";
import { JobExplorerPanel } from "../components/JobExplorerPanel";
import { WorkerStatusPanel } from "../components/WorkerStatusPanel";
import { DlqPanel } from "../components/DlqPanel";
import { ThroughputChart } from "../components/ThroughputChart";

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "queues", label: "Queues" },
  { id: "jobs", label: "Job Explorer" },
  { id: "workers", label: "Workers" },
  { id: "dlq", label: "Dead Letter Queue" },
];

interface Queue {
  queued_count: number;
  running_count: number;
  completed_count: number;
  failed_count: number;
  dead_letter_count: number;
}

export default function Dashboard() {
  const router = useRouter();
  const [tab, setTab] = useState("overview");
  const [checkingSession, setCheckingSession] = useState(true);
  const [userEmail, setUserEmail] = useState<string | null>(null);

  useEffect(() => {
    const token = localStorage.getItem("token");
    if (!token) {
      router.replace("/login");
      return;
    }
    getCurrentUser()
      .then(async (user) => {
        setUserEmail(user.email);
        await ensureDefaultProject();
        setCheckingSession(false);
      })
      .catch(() => {
        logout();
        router.replace("/login");
      });
  }, [router]);

  const { data: queues } = usePolling<{ data: Queue[] }>(
    checkingSession ? null : "/queues?limit=100",
    5000
  );
  const { data: workers } = usePolling<{ data: { status: string }[] }>(
    checkingSession ? null : "/workers",
    5000
  );

  if (checkingSession) {
    return <div className="auth-loading">Loading…</div>;
  }

  const totals = (queues?.data ?? []).reduce(
    (acc, q) => ({
      queued: acc.queued + (q.queued_count ?? 0),
      running: acc.running + (q.running_count ?? 0),
      completed: acc.completed + (q.completed_count ?? 0),
      failed: acc.failed + (q.failed_count ?? 0),
      dlq: acc.dlq + (q.dead_letter_count ?? 0),
    }),
    { queued: 0, running: 0, completed: 0, failed: 0, dlq: 0 }
  );
  const onlineWorkers = (workers?.data ?? []).filter((w) => w.status === "online").length;

  function handleSignOut() {
    logout();
    router.push("/login");
  }

  return (
    <>
      <Head>
        <title>Orbit — Ops Console</title>
      </Head>
      <div className="app-shell">
        <aside className="sidebar">
          <div className="brand">◆ ORBIT</div>
          {TABS.map((t) => (
            <div
              key={t.id}
              className={`nav-item ${tab === t.id ? "active" : ""}`}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </div>
          ))}
          <div className="sidebar-footer">
            <div className="sidebar-user">{userEmail}</div>
            <div className="nav-item" onClick={handleSignOut}>
              Sign out
            </div>
          </div>
        </aside>
        <main className="main">
          <h1 className="page-title">{TABS.find((t) => t.id === tab)?.label}</h1>

          <div className="stat-grid">
            <StatCard label="Queued" value={totals.queued} color="var(--status-queued)" />
            <StatCard label="Running" value={totals.running} color="var(--status-running)" />
            <StatCard label="Completed" value={totals.completed} color="var(--status-completed)" />
            <StatCard label="Failed" value={totals.failed} color="var(--status-failed)" />
            <StatCard label="Dead Letter" value={totals.dlq} color="var(--status-dead_letter)" />
            <StatCard label="Workers Online" value={onlineWorkers} color="var(--status-workers-online)" />
          </div>

          {tab === "overview" && (
            <>
              <ThroughputChart />
              <QueueHealthPanel />
              <WorkerStatusPanel />
            </>
          )}
          {tab === "queues" && <QueueHealthPanel />}
          {tab === "jobs" && <JobExplorerPanel />}
          {tab === "workers" && <WorkerStatusPanel />}
          {tab === "dlq" && <DlqPanel />}
        </main>
      </div>
      <style jsx>{`
        .auth-loading {
          min-height: 100vh;
          display: flex;
          align-items: center;
          justify-content: center;
          color: var(--text-muted);
          font-family: var(--font-mono);
          font-size: 13px;
        }
        .sidebar-footer {
          margin-top: 24px;
          padding-top: 12px;
          border-top: 1px solid var(--border);
        }
        .sidebar-user {
          font-size: 11px;
          color: var(--text-muted);
          padding: 0 10px 8px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
      `}</style>
    </>
  );
}

function StatCard({ label, value, color }: { label: string; value: number; color?: string }) {
  return (
    <div className="stat-card">
      <div className="stat-label">{label}</div>
      <div className="stat-value" style={{ color }}>
        {value}
      </div>
    </div>
  );
}