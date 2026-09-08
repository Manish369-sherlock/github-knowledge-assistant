import { Request, Response, NextFunction } from "express";

interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  message?: string;
}

interface ClientRecord {
  timestamps: number[];
}

/**
 * Creates a zero-dependency in-memory sliding-window rate limiter.
 */
export const createRateLimiter = (options: RateLimiterOptions) => {
  const {
    windowMs,
    maxRequests,
    message = "Too many requests from this IP. Please try again later.",
  } = options;

  const clients = new Map<string, ClientRecord>();

  // Cleanup expired timestamps every 2 minutes
  const cleanupInterval = setInterval(() => {
    const now = Date.now();
    for (const [ip, record] of clients.entries()) {
      record.timestamps = record.timestamps.filter(
        (ts) => now - ts < windowMs
      );
      if (record.timestamps.length === 0) {
        clients.delete(ip);
      }
    }
  }, Math.max(windowMs, 60000));

  // Allow Node process to exit without waiting on timer
  if (cleanupInterval.unref) {
    cleanupInterval.unref();
  }

  return (req: Request, res: Response, next: NextFunction): void => {
    // In test environment with TEST_NO_RATE_LIMIT=true, bypass if desired
    if (process.env.TEST_NO_RATE_LIMIT === "true") {
      return next();
    }

    const ip =
      (req.headers["x-forwarded-for"] as string)?.split(",")[0].trim() ||
      req.socket.remoteAddress ||
      "127.0.0.1";

    const now = Date.now();
    let record = clients.get(ip);

    if (!record) {
      record = { timestamps: [] };
      clients.set(ip, record);
    }

    // Filter out timestamps outside current sliding window
    record.timestamps = record.timestamps.filter((ts) => now - ts < windowMs);

    const resetTimeSeconds = Math.ceil(
      ((record.timestamps[0] || now) + windowMs - now) / 1000
    );

    if (record.timestamps.length >= maxRequests) {
      res.setHeader("RateLimit-Limit", maxRequests);
      res.setHeader("RateLimit-Remaining", 0);
      res.setHeader("RateLimit-Reset", resetTimeSeconds);

      res.status(429).json({
        success: false,
        message,
        retryAfter: resetTimeSeconds,
      });
      return;
    }

    record.timestamps.push(now);
    const remaining = Math.max(0, maxRequests - record.timestamps.length);

    res.setHeader("RateLimit-Limit", maxRequests);
    res.setHeader("RateLimit-Remaining", remaining);
    res.setHeader("RateLimit-Reset", resetTimeSeconds);

    next();
  };
};

/**
 * Strict rate limiter for expensive repository analysis / tarball download / embedding operations.
 * Default: 20 requests per 1-minute window per IP.
 */
export const analyzeRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 20,
  message: "Repository indexing rate limit exceeded. Please wait a minute before analyzing another repository.",
});

/**
 * Moderate rate limiter for search / Q&A queries.
 * Default: 120 queries per 1-minute window per IP.
 */
export const searchRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 120,
  message: "Search query rate limit exceeded. Please slow down.",
});
