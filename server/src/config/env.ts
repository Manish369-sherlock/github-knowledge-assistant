import dotenv from "dotenv";

dotenv.config();

export interface ServerConfig {
  nodeEnv: "development" | "production" | "test";
  port: number;
  corsOrigin: string;
  githubToken: string | undefined;
  rateLimitWindowMs: number;
  rateLimitMaxAnalyze: number;
  rateLimitMaxSearch: number;
}

const parsePort = (value: string | undefined, fallback: number): number => {
  if (!value) return fallback;
  const parsed = parseInt(value, 10);
  return isNaN(parsed) || parsed <= 0 || parsed > 65535 ? fallback : parsed;
};

const getNodeEnv = (): "development" | "production" | "test" => {
  const env = process.env.NODE_ENV?.toLowerCase();
  if (env === "production" || env === "test") {
    return env;
  }
  return "development";
};

export const config: ServerConfig = {
  nodeEnv: getNodeEnv(),
  port: parsePort(process.env.PORT || process.env.SERVER_PORT, 4000),
  corsOrigin: process.env.CORS_ORIGIN?.trim() || "",
  githubToken: process.env.GITHUB_TOKEN?.trim() || undefined,
  rateLimitWindowMs: 60 * 1000,
  rateLimitMaxAnalyze: 20,
  rateLimitMaxSearch: 120,
};

/**
 * Returns the GitHub token if configured, or throws a clean error
 * when an operation actually attempts to interact with GitHub without credentials.
 */
export const requireGithubToken = (): string => {
  if (!config.githubToken) {
    throw new Error(
      "GitHub operations require a valid GITHUB_TOKEN configured in your environment or server/.env file."
    );
  }
  return config.githubToken;
};