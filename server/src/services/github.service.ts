import { requireGithubToken } from "../config/env.js";

const GITHUB_API_URL = "https://api.github.com";

const getGithubHeaders = () => {
  const token = requireGithubToken();

  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
  };
};

export const getRepository = async (
  owner: string,
  repo: string
) => {
  const response = await fetch(
    `${GITHUB_API_URL}/repos/${owner}/${repo}`,
    {
      headers: getGithubHeaders(),
    }
  );

  if (!response.ok) {
    throw new Error(
      `GitHub API error: ${response.status} ${response.statusText}`
    );
  }

  return response.json();
};

export const getRepositoryTree = async (
  owner: string,
  repo: string,
  branch: string
) => {
  const response = await fetch(
    `${GITHUB_API_URL}/repos/${owner}/${repo}/git/trees/${encodeURIComponent(
      branch
    )}?recursive=1`,
    {
      headers: getGithubHeaders(),
    }
  );

  if (!response.ok) {
    throw new Error(
      `GitHub tree API error: ${response.status} ${response.statusText}`
    );
  }

  return response.json();
};

export const getRepositoryCommitSha = async (
  owner: string,
  repo: string,
  branch: string
) => {
  const response = await fetch(
    `${GITHUB_API_URL}/repos/${owner}/${repo}/commits/${encodeURIComponent(
      branch
    )}`,
    {
      headers: getGithubHeaders(),
    }
  );

  if (!response.ok) {
    throw new Error(
      `GitHub commit API error: ${response.status} ${response.statusText}`
    );
  }

  const data = await response.json();

  if (!data.sha) {
    throw new Error("GitHub commit response did not contain a SHA");
  }

  return data.sha as string;
};

export const getFileContent = async (
  owner: string,
  repo: string,
  path: string
) => {
  const encodedPath = path
    .split("/")
    .map(encodeURIComponent)
    .join("/");

  const response = await fetch(
    `${GITHUB_API_URL}/repos/${owner}/${repo}/contents/${encodedPath}`,
    {
      headers: getGithubHeaders(),
    }
  );

  if (!response.ok) {
    throw new Error(
      `GitHub file API error: ${response.status} ${response.statusText}`
    );
  }

  return response.json();
};

export const getRepositoryTarball = async (
  owner: string,
  repo: string,
  ref: string
): Promise<Buffer> => {
  const response = await fetch(
    `${GITHUB_API_URL}/repos/${owner}/${repo}/tarball/${encodeURIComponent(ref)}`,
    {
      headers: getGithubHeaders(),
      redirect: "follow",
    }
  );

  if (!response.ok) {
    throw new Error(
      `GitHub tarball API error: ${response.status} ${response.statusText}`
    );
  }

  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer);
};

export const getGithubRateLimit = async () => {
  const response = await fetch(
    `${GITHUB_API_URL}/rate_limit`,
    {
      headers: getGithubHeaders(),
    }
  );

  if (!response.ok) {
    throw new Error(
      `GitHub rate limit API error: ${response.status} ${response.statusText}`
    );
  }

  return response.json();
};