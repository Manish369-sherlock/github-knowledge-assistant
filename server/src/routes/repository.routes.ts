import { Router } from "express";
import { analyzeRepository } from "../controllers/repository.controller.js";

const router = Router();

router.post("/repositories/analyze", analyzeRepository);

export default router;