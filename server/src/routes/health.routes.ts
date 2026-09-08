import { Router, Request, Response } from "express";
import { config } from "../config/env.js";
import { getAllCachedRepositories } from "../services/repository-cache.service.js";
import { checkStorageReadiness } from "../services/storage/partitioned-store.service.js";
import { initializeStore } from "../services/vector.service.js";

const router = Router();

const toMb = (bytes: number): number =>
  Math.round((bytes / 1024 / 1024) * 100) / 100;

/**
 * GET /api/health
 * Comprehensive yet lightweight health endpoint without exposing secrets or paths.
 */
router.get("/health", async (_req: Request, res: Response) => {
  const mem = process.memoryUsage();

  let repoCount = 0;
  let totalChunks = 0;
  let totalVectors = 0;

  try {
    const repos = await getAllCachedRepositories();
    repoCount = repos.length;
    for (const r of repos) {
      totalChunks += r.chunkCount || 0;
      totalVectors += r.vectorCount || 0;
    }
  } catch {
    // Non-fatal if cache reading fails in health check
  }

  res.status(200).json({
    success: true,
    service: "github-knowledge-assistant-api",
    status: "healthy",
    uptime: Math.round(process.uptime() * 100) / 100,
    environment: config.nodeEnv,
    timestamp: new Date().toISOString(),
    memory: {
      heapUsedMb: toMb(mem.heapUsed),
      heapTotalMb: toMb(mem.heapTotal),
      rssMb: toMb(mem.rss),
    },
    repositories: {
      count: repoCount,
      totalChunks,
      totalVectors,
    },
  });
});

/**
 * GET /api/ready
 * Readiness check verifying the local storage and vector subsystems are operational.
 */
router.get("/ready", async (_req: Request, res: Response) => {
  try {
    await initializeStore();
    const isReady = await checkStorageReadiness();

    if (isReady) {
      res.status(200).json({
        success: true,
        status: "ready",
        timestamp: new Date().toISOString(),
        storage: "connected",
      });
      return;
    }

    res.status(503).json({
      success: false,
      status: "not_ready",
      timestamp: new Date().toISOString(),
      storage: "unavailable",
      message: "Vector storage directory is not accessible",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Storage initialization failed";
    res.status(503).json({
      success: false,
      status: "not_ready",
      timestamp: new Date().toISOString(),
      storage: "unavailable",
      message,
    });
  }
});

export default router;