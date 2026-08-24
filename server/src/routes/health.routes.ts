import { Router } from "express";

const router = Router();

router.get("/health", (_req, res) => {
  res.json({
    success: true,
    service: "github-knowledge-assistant-api",
    status: "healthy",
  });
});

export default router;