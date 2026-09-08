import { config } from "./config/env.js";
import express from "express";

import { corsMiddleware } from "./middleware/cors.middleware.js";
import { securityHeadersMiddleware } from "./middleware/security.middleware.js";
import {
  errorHandlerMiddleware,
  notFoundMiddleware,
} from "./middleware/error.middleware.js";

import healthRoutes from "./routes/health.routes.js";
import repositoryRoutes from "./routes/repository.routes.js";
import searchRoutes from "./routes/search.routes.js";

export const app = express();

// 1. Security Headers
app.use(securityHeadersMiddleware);

// 2. Configurable CORS
app.use(corsMiddleware);

// 3. Request Body Size Limit (1MB)
app.use(express.json({ limit: "1mb" }));

// 4. API Routes
app.use("/api", healthRoutes);
app.use("/api", repositoryRoutes);
app.use("/api", searchRoutes);

// 5. 404 & Centralized Error Handler
app.use(notFoundMiddleware);
app.use(errorHandlerMiddleware);

const PORT = config.port;

if (config.nodeEnv !== "test") {
  app.listen(PORT, () => {
    console.log(`API running on port ${PORT} (${config.nodeEnv})`);
  });
}
