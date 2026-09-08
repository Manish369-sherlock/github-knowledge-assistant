import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  bufferToFloat32Array,
  repositoryMutex,
  sanitizeRepositoryId,
  vectorsToBuffer,
} from "./storage-utils.js";

export interface RepositoryMetadata {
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
  totalCandidateFiles?: number;
  totalGeneratedChunks?: number;
  isTruncated?: boolean;
}

export interface StoredChunk {
  id: string;
  repositoryId: string;
  path: string;
  content: string;
  chunkIndex: number;
}

export interface StoredRepositoryIndex {
  metadata: RepositoryMetadata;
  chunks: StoredChunk[];
  vectors: Float32Array;
  dimensions: number;
}

const DEFAULT_DIMENSIONS = 384;
const MAX_LOADED_REPOSITORIES = 8;

const dataDirectory = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../data"
);

const indicesDirectory = join(dataDirectory, "indices");

/**
 * In-memory LRU cache of loaded repository indices.
 */
class RepositoryIndexLRUCache {
  private cache = new Map<string, StoredRepositoryIndex>();
  private maxSize: number;

  constructor(maxSize = MAX_LOADED_REPOSITORIES) {
    this.maxSize = maxSize;
  }

  get(repositoryId: string): StoredRepositoryIndex | undefined {
    const item = this.cache.get(repositoryId);
    if (!item) return undefined;
    // Move to end of insertion order for LRU tracking
    this.cache.delete(repositoryId);
    this.cache.set(repositoryId, item);
    return item;
  }

  set(repositoryId: string, index: StoredRepositoryIndex): void {
    if (this.cache.has(repositoryId)) {
      this.cache.delete(repositoryId);
    } else if (this.cache.size >= this.maxSize) {
      // Evict oldest entry (first key in map)
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(repositoryId, index);
  }

  delete(repositoryId: string): boolean {
    return this.cache.delete(repositoryId);
  }

  clear(): void {
    this.cache.clear();
  }

  has(repositoryId: string): boolean {
    return this.cache.has(repositoryId);
  }

  size(): number {
    return this.cache.size;
  }
}

export const inMemoryIndexCache = new RepositoryIndexLRUCache();

export const getIndicesDirectory = (): string => indicesDirectory;

export const getRepositoryDirectory = (repositoryId: string): string => {
  const safeName = sanitizeRepositoryId(repositoryId);
  return join(indicesDirectory, safeName);
};

/**
 * Check if an index directory exists on disk for a repository.
 */
export const hasRepositoryPartition = async (
  repositoryId: string
): Promise<boolean> => {
  if (inMemoryIndexCache.has(repositoryId)) {
    return true;
  }

  const repoDir = getRepositoryDirectory(repositoryId);
  try {
    const s = await stat(repoDir);
    return s.isDirectory();
  } catch {
    return false;
  }
};

/**
 * Atomically save a repository partition to disk and update LRU cache.
 */
export const saveRepositoryPartition = async (
  metadata: RepositoryMetadata,
  chunks: StoredChunk[],
  embeddings: number[][],
  dimensions = DEFAULT_DIMENSIONS
): Promise<void> => {
  const repositoryId = metadata.repositoryId;

  return repositoryMutex.withLock(repositoryId, async () => {
    const repoDir = getRepositoryDirectory(repositoryId);
    await mkdir(repoDir, { recursive: true });

    const vectorBuffer = vectorsToBuffer(embeddings, dimensions);
    const floatArray = bufferToFloat32Array(vectorBuffer);

    // Prepare temp files
    const metaTmp = join(repoDir, "meta.json.tmp");
    const chunksTmp = join(repoDir, "chunks.json.tmp");
    const vectorsTmp = join(repoDir, "vectors.bin.tmp");

    // Write temp files
    await writeFile(metaTmp, JSON.stringify(metadata, null, 2), "utf-8");
    await writeFile(chunksTmp, JSON.stringify(chunks), "utf-8");
    await writeFile(vectorsTmp, vectorBuffer);

    // Atomically rename all three
    await rename(metaTmp, join(repoDir, "meta.json"));
    await rename(chunksTmp, join(repoDir, "chunks.json"));
    await rename(vectorsTmp, join(repoDir, "vectors.bin"));

    // Update in-memory LRU cache
    inMemoryIndexCache.set(repositoryId, {
      metadata,
      chunks,
      vectors: floatArray,
      dimensions,
    });
  });
};

/**
 * Load a repository partition on demand (checking memory first).
 */
export const loadRepositoryPartition = async (
  repositoryId: string
): Promise<StoredRepositoryIndex | undefined> => {
  // 1. Check in-memory LRU cache
  const cached = inMemoryIndexCache.get(repositoryId);
  if (cached) {
    return cached;
  }

  // 2. Load from disk with lock protection
  return repositoryMutex.withLock(repositoryId, async () => {
    // Re-check after acquiring lock in case another call loaded it
    const alreadyLoaded = inMemoryIndexCache.get(repositoryId);
    if (alreadyLoaded) {
      return alreadyLoaded;
    }

    const repoDir = getRepositoryDirectory(repositoryId);
    const metaPath = join(repoDir, "meta.json");
    const chunksPath = join(repoDir, "chunks.json");
    const vectorsPath = join(repoDir, "vectors.bin");

    try {
      const [metaContent, chunksContent, vectorsBuffer] = await Promise.all([
        readFile(metaPath, "utf-8"),
        readFile(chunksPath, "utf-8"),
        readFile(vectorsPath),
      ]);

      const metadata: RepositoryMetadata = JSON.parse(metaContent);
      const chunks: StoredChunk[] = JSON.parse(chunksContent);
      const vectors = bufferToFloat32Array(vectorsBuffer);
      const dimensions = DEFAULT_DIMENSIONS;

      // Validate vector alignment
      if (vectors.length !== chunks.length * dimensions) {
        throw new Error(
          `Corrupt repository index for ${repositoryId}: expected ${
            chunks.length * dimensions
          } floats, found ${vectors.length}`
        );
      }

      const index: StoredRepositoryIndex = {
        metadata,
        chunks,
        vectors,
        dimensions,
      };

      inMemoryIndexCache.set(repositoryId, index);
      return index;
    } catch (error) {
      const isMissing =
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT";

      if (isMissing) {
        return undefined;
      }
      throw error;
    }
  });
};

/**
 * Update only metadata for an existing repository partition.
 */
export const saveRepositoryMetadataOnly = async (
  metadata: RepositoryMetadata
): Promise<void> => {
  const repositoryId = metadata.repositoryId;

  return repositoryMutex.withLock(repositoryId, async () => {
    const repoDir = getRepositoryDirectory(repositoryId);
    await mkdir(repoDir, { recursive: true });

    const metaTmp = join(repoDir, "meta.json.tmp");
    await writeFile(metaTmp, JSON.stringify(metadata, null, 2), "utf-8");
    await rename(metaTmp, join(repoDir, "meta.json"));

    // Update metadata in loaded cache if currently in RAM
    const loaded = inMemoryIndexCache.get(repositoryId);
    if (loaded) {
      loaded.metadata = metadata;
    }
  });
};

/**
 * Delete a repository partition from memory and disk.
 */
export const deleteRepositoryPartition = async (
  repositoryId: string
): Promise<boolean> => {
  return repositoryMutex.withLock(repositoryId, async () => {
    inMemoryIndexCache.delete(repositoryId);
    const repoDir = getRepositoryDirectory(repositoryId);

    try {
      await rm(repoDir, { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  });
};

/**
 * List all indexed repository partitions from disk metadata.
 */
export const listRepositoryPartitions = async (): Promise<RepositoryMetadata[]> => {
  try {
    await mkdir(indicesDirectory, { recursive: true });
    const entries = await readdir(indicesDirectory, { withFileTypes: true });
    const results: RepositoryMetadata[] = [];

    for (const entry of entries) {
      if (entry.isDirectory()) {
        const metaPath = join(indicesDirectory, entry.name, "meta.json");
        try {
          const content = await readFile(metaPath, "utf-8");
          const meta: RepositoryMetadata = JSON.parse(content);
          if (meta && typeof meta.repositoryId === "string") {
            results.push(meta);
          }
        } catch {
          // Ignore incomplete or non-index directories
        }
      }
    }

    return results;
  } catch (error) {
    const isMissing =
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT";

    if (isMissing) {
      return [];
    }
    throw error;
  }
};

/**
 * Check if the partitioned vector storage subsystem is accessible and ready.
 */
export const checkStorageReadiness = async (): Promise<boolean> => {
  try {
    await mkdir(indicesDirectory, { recursive: true });
    const s = await stat(indicesDirectory);
    return s.isDirectory();
  } catch {
    return false;
  }
};

