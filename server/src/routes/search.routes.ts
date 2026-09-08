import { Router } from "express";
import { searchRepositoryController } from "../controllers/search.controller.js";
import { searchRateLimiter } from "../middleware/rate-limiter.middleware.js";
import { validateSearchRequest } from "../middleware/validation.middleware.js";

const router = Router();

router.post(
  "/repositories/search",
  searchRateLimiter,
  validateSearchRequest,
  searchRepositoryController
);

export default router;