import express from "express";
import cors from "cors";
import { authRouter } from "./routes/auth";
import { projectsRouter } from "./routes/projects";
import { queuesRouter } from "./routes/queues";
import { jobsRouter } from "./routes/jobs";
import { workersRouter } from "./routes/workers";
import { dlqRouter } from "./routes/dlq";
import { metricsRouter } from "./routes/metrics";
import { requireAuth } from "./middleware/auth";
import { errorHandler } from "./middleware/errorHandler";
import { requestLogger } from "./middleware/logger";

export function createApp() {
  const app = express();

  app.use(
    cors({
      origin: process.env.FRONTEND_URL ?? "http://localhost:3000",
      methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
    })
  );

  app.use(express.json());
  app.use(requestLogger);

  app.get("/health", (_req, res) => res.json({ status: "ok" }));

  app.use("/api/auth", authRouter);

  app.use("/api", requireAuth);
  app.use("/api/projects", projectsRouter);
  app.use("/api/queues", queuesRouter);
  app.use("/api/jobs", jobsRouter);
  app.use("/api/workers", workersRouter);
  app.use("/api/dlq", dlqRouter);
  app.use("/api/metrics", metricsRouter);

  app.use(errorHandler);
  return app;
}