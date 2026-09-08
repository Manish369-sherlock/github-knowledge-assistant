import { Request, Response, NextFunction } from "express";

/**
 * Standard HTTP security headers middleware.
 */
export const securityHeadersMiddleware = (
  _req: Request,
  res: Response,
  next: NextFunction
): void => {
  // Prevent MIME type sniffing
  res.setHeader("X-Content-Type-Options", "nosniff");

  // Clickjacking protection
  res.setHeader("X-Frame-Options", "DENY");

  // Modern XSS filter directive
  res.setHeader("X-XSS-Protection", "0");

  // Referrer control
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");

  // Remove Express footprint
  res.removeHeader("X-Powered-By");

  next();
};
