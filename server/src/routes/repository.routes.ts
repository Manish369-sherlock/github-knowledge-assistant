import { Router } from "express";
import {
  analyzeRepository,
  deleteRepository,
  listRepositories,
} from "../controllers/repository.controller.js";
import { analyzeRateLimiter } from "../middleware/rate-limiter.middleware.js";
import {
  validateAnalyzeRequest,
  validateRepositoryParams,
} from "../middleware/validation.middleware.js";

const router = Router();

router.get("/repositories", listRepositories);
router.post(
  "/repositories/analyze",
  analyzeRateLimiter,
  validateAnalyzeRequest,
  analyzeRepository
);
router.delete(
  "/repositories/:owner/:repo",
  validateRepositoryParams,
  deleteRepository
);

export default router;