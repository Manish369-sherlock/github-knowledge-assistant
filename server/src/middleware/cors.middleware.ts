import { Request, Response, NextFunction } from "express";
import { config } from "../config/env.js";

/**
 * Parses and returns the list of allowed CORS origins from environment.
 */
export const getAllowedOrigins = (): string[] | "*" => {
  const envOrigins = config.corsOrigin || process.env.CORS_ORIGIN;
  if (!envOrigins || envOrigins.trim() === "") {
    return [
      "http://localhost:3000",
      "http://127.0.0.1:3000",
      "http://localhost:4000",
    ];
  }

  if (envOrigins.trim() === "*") {
    return "*";
  }

  return envOrigins
    .split(",")
    .map((origin) => origin.trim().replace(/\/$/, ""))
    .filter(Boolean);
};

/**
 * Zero-dependency configurable CORS middleware.
 */
export const corsMiddleware = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  const origin = req.headers.origin;
  const allowedOrigins = getAllowedOrigins();

  if (allowedOrigins === "*") {
    res.setHeader("Access-Control-Allow-Origin", "*");
  } else if (origin && allowedOrigins.includes(origin.replace(/\/$/, ""))) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Credentials", "true");
  }

  res.setHeader(
    "Access-Control-Allow-Methods",
    "GET, POST, PUT, DELETE, OPTIONS"
  );
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, X-Requested-With, Accept"
  );
  res.setHeader("Access-Control-Max-Age", "86400");

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  next();
};
