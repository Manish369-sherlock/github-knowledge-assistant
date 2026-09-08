import { Request, Response, NextFunction } from "express";

const GITHUB_OWNER_REGEX = /^[a-zA-Z0-9_-]{1,100}$/;
const GITHUB_REPO_REGEX = /^[a-zA-Z0-9_\-\.]{1,100}$/;
const REPOSITORY_ID_REGEX = /^[a-zA-Z0-9_-]{1,100}\/[a-zA-Z0-9_\-\.]{1,100}$/;

/**
 * Validate repository analysis request payload.
 */
export const validateAnalyzeRequest = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  const { repositoryUrl } = req.body;

  if (!repositoryUrl || typeof repositoryUrl !== "string") {
    res.status(400).json({
      success: false,
      message: "repositoryUrl is required and must be a string",
    });
    return;
  }

  const rawTrimmed = repositoryUrl.trim();

  if (rawTrimmed.includes("..") || rawTrimmed.includes("\\")) {
    res.status(400).json({
      success: false,
      message: "Directory traversal sequences or backslashes are forbidden",
    });
    return;
  }

  let url: URL;
  try {
    url = new URL(rawTrimmed);
  } catch {
    res.status(400).json({
      success: false,
      message: "Invalid repository URL format",
    });
    return;
  }

  if (url.hostname !== "github.com" && url.hostname !== "www.github.com") {
    res.status(400).json({
      success: false,
      message: "Only GitHub repository URLs (github.com) are supported",
    });
    return;
  }

  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length < 2) {
    res.status(400).json({
      success: false,
      message: "GitHub URL must include both owner and repository name (e.g. https://github.com/owner/repo)",
    });
    return;
  }

  const [owner, rawRepo] = parts;
  const repo = rawRepo.replace(/\.git$/i, "");

  if (!GITHUB_OWNER_REGEX.test(owner) || !GITHUB_REPO_REGEX.test(repo)) {
    res.status(400).json({
      success: false,
      message: "Repository owner or name contains invalid characters",
    });
    return;
  }

  if (owner.includes("..") || repo.includes("..")) {
    res.status(400).json({
      success: false,
      message: "Directory traversal sequences are forbidden",
    });
    return;
  }

  next();
};

/**
 * Validate repository search request payload.
 */
export const validateSearchRequest = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  const { repositoryId, query, limit, conversationHistory } = req.body;

  if (!repositoryId || typeof repositoryId !== "string") {
    res.status(400).json({
      success: false,
      message: "repositoryId is required and must be a string (owner/repo)",
    });
    return;
  }

  if (!REPOSITORY_ID_REGEX.test(repositoryId.trim())) {
    res.status(400).json({
      success: false,
      message: "Invalid repositoryId format. Expected 'owner/repo'",
    });
    return;
  }

  if (!query || typeof query !== "string" || query.trim() === "") {
    res.status(400).json({
      success: false,
      message: "query is required and cannot be empty",
    });
    return;
  }

  if (query.length > 2000) {
    res.status(400).json({
      success: false,
      message: "query exceeds maximum allowed length of 2,000 characters",
    });
    return;
  }

  if (limit !== undefined) {
    const numLimit = Number(limit);
    if (isNaN(numLimit) || numLimit < 1 || numLimit > 50) {
      res.status(400).json({
        success: false,
        message: "limit must be a number between 1 and 50",
      });
      return;
    }
  }

  if (conversationHistory !== undefined && !Array.isArray(conversationHistory)) {
    res.status(400).json({
      success: false,
      message: "conversationHistory must be an array of messages",
    });
    return;
  }

  next();
};

/**
 * Validate repository URL parameters (:owner, :repo).
 */
export const validateRepositoryParams = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  const { owner, repo } = req.params;

  if (
    !owner ||
    !repo ||
    typeof owner !== "string" ||
    typeof repo !== "string"
  ) {
    res.status(400).json({
      success: false,
      message: "owner and repo parameters are required",
    });
    return;
  }

  if (!GITHUB_OWNER_REGEX.test(owner) || !GITHUB_REPO_REGEX.test(repo)) {
    res.status(400).json({
      success: false,
      message: "Invalid owner or repository name in URL parameters",
    });
    return;
  }

  next();
};
