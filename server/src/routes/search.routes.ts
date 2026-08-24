import { Router } from "express";
import { searchRepositoryController } from "../controllers/search.controller.js";

const router = Router();

router.post(
  "/repositories/search",
  searchRepositoryController
);

export default router;