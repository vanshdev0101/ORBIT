import { useEffect, useRef } from "react";
import { Chart, ChartConfiguration } from "chart.js/auto";
import { usePolling } from "../lib/api";

interface ThroughputPoint {
  hour: string;
  completed: number;
  failed: number;
}

export function ThroughputChart() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<Chart | null>(null);
  const { data, error } = usePolling<{ data: ThroughputPoint[] }>("/metrics/throughput?hours=24", 30000);

  useEffect(() => {
    if (!data?.data || !canvasRef.current) return;

    const labels = data.data.map((p) =>
      new Date(p.hour).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    );
    const completed = data.data.map((p) => p.completed);
    const failed = data.data.map((p) => p.failed);

    const isDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const tickColor = isDark ? "#a89f94" : "#7a736a";
    const gridColor = isDark ? "#2c2c2a" : "#e1e0d9";

    const config: ChartConfiguration = {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            label: "Completed",
            data: completed,
            borderColor: "#6D98BA",
            backgroundColor: "rgba(109,152,186,0.1)",
            fill: true,
            tension: 0.3,
            pointRadius: 0,
            borderWidth: 2,
          },
          {
            label: "Failed",
            data: failed,
            borderColor: "#C17767",
            backgroundColor: "rgba(193,119,103,0.1)",
            fill: true,
            tension: 0.3,
            pointRadius: 0,
            borderWidth: 2,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: {
            grid: { display: false },
            ticks: { color: tickColor, maxRotation: 0, autoSkip: true, maxTicksLimit: 8 },
          },
          y: {
            grid: { color: gridColor },
            ticks: { color: tickColor },
            beginAtZero: true,
          },
        },
      },
    };

    chartRef.current?.destroy();
    chartRef.current = new Chart(canvasRef.current, config);

    return () => {
      chartRef.current?.destroy();
      chartRef.current = null;
    };
  }, [data]);

  return (
    <div className="panel">
      <div className="panel-header">
        <span>Throughput (last 24h)</span>
      </div>
      <div style={{ padding: "16px" }}>
        <div style={{ display: "flex", gap: 16, marginBottom: 8, fontSize: 12, color: "var(--text-muted)" }}>
          <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <span style={{ width: 10, height: 10, borderRadius: 2, background: "#6D98BA" }} />
            Completed
          </span>
          <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <span style={{ width: 10, height: 10, borderRadius: 2, background: "#C17767" }} />
            Failed
          </span>
        </div>
        {error && <div className="error-banner">{error}</div>}
        <div style={{ position: "relative", width: "100%", height: 240 }}>
          <canvas
            ref={canvasRef}
            role="img"
            aria-label="Line chart of completed and failed jobs per hour over the last 24 hours"
          />
        </div>
      </div>
    </div>
  );
}