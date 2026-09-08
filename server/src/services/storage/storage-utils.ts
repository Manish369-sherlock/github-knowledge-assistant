/**
 * Storage utilities for repository-partitioned vector indexing.
 */

/**
 * Sanitize a repository ID for safe cross-platform directory names.
 * Replaces slashes with double underscores and eliminates unsafe path characters.
 *
 * Example: "facebook/react" -> "facebook__react"
 */
export const sanitizeRepositoryId = (repositoryId: string): string => {
  if (!repositoryId || typeof repositoryId !== "string") {
    throw new Error("Repository ID must be a non-empty string");
  }

  // Neutralize path traversal sequences (..)
  const noTraversal = repositoryId.trim().replace(/\.\.+/g, "");

  // Replace forward and backward slashes with double underscores
  const normalized = noTraversal.replace(/[/\\]+/g, "__");

  // Replace any character that is not alphanumeric, underscore, hyphen, or dot
  const sanitized = normalized.replace(/[^a-zA-Z0-9_\-\.]/g, "_");

  // Strip leading and trailing underscores, dots, or dashes
  return sanitized.replace(/^[_.\-]+|[_.\-]+$/g, "") || "unnamed_repo";
};

/**
 * Async Keyed Mutex to serialize operations per repository while allowing
 * concurrent operations across different repositories.
 */
export class KeyedMutex {
  private queues = new Map<string, Promise<void>>();

  /**
   * Execute an asynchronous task exclusively for the given key.
   */
  async withLock<T>(key: string, task: () => Promise<T>): Promise<T> {
    const currentQueue = this.queues.get(key) || Promise.resolve();

    let releaseLock: () => void = () => {};
    const nextLock = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });

    // Chain this lock onto the current queue
    this.queues.set(key, currentQueue.then(() => nextLock));

    await currentQueue;
    try {
      return await task();
    } finally {
      releaseLock();
      // Clean up queue map if no pending operations remain
      if (this.queues.get(key) === currentQueue.then(() => nextLock)) {
        this.queues.delete(key);
      }
    }
  }

  /**
   * Check if a lock is currently active for a key.
   */
  isLocked(key: string): boolean {
    return this.queues.has(key);
  }
}

export const repositoryMutex = new KeyedMutex();

/**
 * Convert an array of float embeddings into a single contiguous binary Buffer (Float32Array).
 */
export const vectorsToBuffer = (
  embeddings: number[][],
  dimensions = 384
): Buffer => {
  const count = embeddings.length;
  const flat = new Float32Array(count * dimensions);

  for (let i = 0; i < count; i++) {
    const vec = embeddings[i];
    if (!vec || vec.length !== dimensions) {
      throw new Error(
        `Invalid vector dimensions at index ${i}. Expected ${dimensions}, received ${vec?.length}`
      );
    }
    const offset = i * dimensions;
    for (let d = 0; d < dimensions; d++) {
      flat[offset + d] = vec[d];
    }
  }

  return Buffer.from(flat.buffer, flat.byteOffset, flat.byteLength);
};

/**
 * Convert a binary Buffer back into a Float32Array.
 */
export const bufferToFloat32Array = (buffer: Buffer): Float32Array => {
  const byteOffset = buffer.byteOffset;
  const byteLength = buffer.byteLength;
  // Ensure 4-byte alignment
  if (byteLength % 4 !== 0) {
    throw new Error(`Buffer byteLength ${byteLength} is not a multiple of 4 (Float32)`);
  }
  return new Float32Array(
    buffer.buffer.slice(byteOffset, byteOffset + byteLength)
  );
};

/**
 * Extract a single vector as number[] from a flat Float32Array.
 */
export const extractVectorFromFlat = (
  flat: Float32Array,
  index: number,
  dimensions = 384
): number[] => {
  const offset = index * dimensions;
  const result: number[] = new Array(dimensions);
  for (let d = 0; d < dimensions; d++) {
    result[d] = flat[offset + d];
  }
  return result;
};

/**
 * High-performance cosine similarity against a flat Float32Array slice.
 * Avoids object allocation in tight loops.
 */
export const fastCosineSimilarity = (
  query: Float32Array | number[],
  flatTarget: Float32Array,
  targetChunkIndex: number,
  dimensions = 384
): number => {
  const targetOffset = targetChunkIndex * dimensions;
  let dotProduct = 0;
  let magnitudeA = 0;
  let magnitudeB = 0;

  for (let i = 0; i < dimensions; i++) {
    const a = query[i];
    const b = flatTarget[targetOffset + i];

    dotProduct += a * b;
    magnitudeA += a * a;
    magnitudeB += b * b;
  }

  if (magnitudeA === 0 || magnitudeB === 0) {
    return 0;
  }

  return dotProduct / (Math.sqrt(magnitudeA) * Math.sqrt(magnitudeB));
};
