import { Request, Response, NextFunction } from "express";

/**
 * 404 Not Found handler for unmatched routes.
 */
export const notFoundMiddleware = (
  req: Request,
  res: Response
): void => {
  const message = `Endpoint ${req.method} ${req.originalUrl} not found`;
  res.status(404).json({
    success: false,
    message,
    error: {
      code: "NOT_FOUND",
      message,
    },
  });
};

/**
 * Centralized production-safe error handling middleware.
 * Prevents leaking stack traces, filesystem internals, or tokens in production.
 */
export const errorHandlerMiddleware = (
  err: any,
  req: Request,
  res: Response,
  _next: NextFunction
): void => {
  const isProduction = process.env.NODE_ENV === "production";
  const statusCode = typeof err.status === "number" && err.status >= 400 && err.status < 600
    ? err.status
    : 500;

  // Log error safely on server
  console.error(`[Server Error] ${req.method} ${req.originalUrl}:`, err.message || err);
  if (!isProduction && err.stack) {
    console.error(err.stack);
  }

  // Sanitize message in production
  let clientMessage = err.message || "An unexpected error occurred.";
  let errorCode = err.code || (statusCode === 404 ? "NOT_FOUND" : statusCode === 400 ? "BAD_REQUEST" : "INTERNAL_ERROR");

  if (isProduction && statusCode === 500) {
    clientMessage = "An internal server error occurred. Please try again later.";
    errorCode = "INTERNAL_SERVER_ERROR";
  }

  res.status(statusCode).json({
    success: false,
    message: clientMessage,
    error: {
      code: errorCode,
      message: clientMessage,
    },
  });
};
