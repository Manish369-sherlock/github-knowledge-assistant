import "./config/env.js";
import express from "express";
import cors from "cors";

import healthRoutes from "./routes/health.routes.js";
import repositoryRoutes from "./routes/repository.routes.js";
import searchRoutes from "./routes/search.routes.js";

const app = express();

app.use(
  cors({
    origin: "http://localhost:3000",
    credentials: true,
  })
);

app.use(express.json());

app.use("/api", healthRoutes);
app.use("/api", repositoryRoutes);
app.use("/api", searchRoutes);

const PORT = process.env.PORT || 4000;

app.listen(PORT, () => {
  console.log(`API running on http://localhost:${PORT}`);
});