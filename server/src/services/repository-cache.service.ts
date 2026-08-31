import {
  mkdir,
  readFile,
  rename,
  writeFile,
} from "node:fs/promises";

import {
  dirname,
  join,
} from "node:path";

import {
  fileURLToPath,
} from "node:url";

export interface RepositoryCache {
  repositoryId: string;
  owner: string;
  repo: string;
  defaultBranch: string;
  commitSha: string;
  indexedAt: string;
  fileCount: number;
  chunkCount: number;
  vectorCount: number;
  indexVersion?: number;
}

/* Bump this whenever a change requires repositories to be re-indexed. */
export const REPOSITORY_INDEX_VERSION = 6;

const dataDirectory = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../data"
);

const cachePath = join(
  dataDirectory,
  "repositories.json"
);

let repositories: RepositoryCache[] = [];
let initialized = false;

export const initializeRepositoryCache =
  async () => {
    if (initialized) {
      return;
    }

    try {
      const content = await readFile(
        cachePath,
        "utf-8"
      );

      const parsed = JSON.parse(content);

      if (Array.isArray(parsed)) {
        repositories = parsed.filter(
          (repository) =>
            typeof repository.repositoryId ===
              "string" &&
            typeof repository.owner === "string" &&
            typeof repository.repo === "string" &&
            typeof repository.defaultBranch ===
              "string" &&
            typeof repository.commitSha ===
              "string" &&
            typeof repository.indexedAt ===
              "string" &&
            typeof repository.fileCount ===
              "number" &&
            typeof repository.chunkCount ===
              "number" &&
              typeof repository.vectorCount ===
              "number" &&
            (typeof repository.indexVersion === "undefined" ||
              typeof repository.indexVersion === "number")
        );
      }
    } catch (error) {
      const isMissingFile =
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT";

      if (!isMissingFile) {
        throw error;
      }
    }

    initialized = true;
  };

const persistRepositoryCache =
  async () => {
    await mkdir(
      dataDirectory,
      {
        recursive: true,
      }
    );

    const temporaryPath =
      `${cachePath}.tmp`;

    await writeFile(
      temporaryPath,
      JSON.stringify(
        repositories,
        null,
        2
      ),
      "utf-8"
    );

    await rename(
      temporaryPath,
      cachePath
    );
  };

export const getCachedRepository =
  async (
    repositoryId: string
  ) => {
    await initializeRepositoryCache();

    return repositories.find(
      (repository) =>
        repository.repositoryId ===
        repositoryId
    );
  };

export const saveRepositoryCache =
  async (
    repository: RepositoryCache
  ) => {
    await initializeRepositoryCache();

    repositories = [
      ...repositories.filter(
        (item) =>
          item.repositoryId !==
          repository.repositoryId
      ),
      repository,
    ];

    await persistRepositoryCache();
  };
