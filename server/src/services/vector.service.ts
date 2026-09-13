import {
  deleteRepositoryPartition,
  listRepositoryPartitions,
  loadRepositoryPartition,
  RepositoryMetadata,
  saveRepositoryPartition,
  StoredChunk,
  StoredRepositoryIndex,
} from "./storage/partitioned-store.service.js";

import {
  extractVectorFromFlat,
  fastCosineSimilarity,
  repositoryMutex,
} from "./storage/storage-utils.js";

import { migrateLegacyDataIfNeeded } from "./storage/migration.service.js";

export interface VectorDocument {
  id: string;
  repositoryId: string;
  path: string;
  content: string;
  chunkIndex: number;
  embedding: number[];
}

export interface ScoredVectorDocument extends VectorDocument {
  score: number;
  rawScore?: number;
  /** True cosine similarity bounded in [-1, 1] */
  similarity?: number;
}

// Xenova/all-MiniLM-L6-v2 produces 384-dimensional vectors.
export const EMBEDDING_DIMENSIONS = 384;

let storeInitialization: Promise<void> | undefined;

/**
 * Initialize storage and trigger legacy migration if needed.
 */
export const initializeStore = async (): Promise<void> => {
  if (!storeInitialization) {
    storeInitialization = (async () => {
      const result = await migrateLegacyDataIfNeeded();
      if (result.status === "migrated") {
        console.log(
          `Phase 3: Migrated ${result.migratedCount} repositories to partitioned storage.`
        );
      } else if (result.status === "failed") {
        console.warn(`Phase 3 Migration Warning: ${result.error}`);
      }
    })();
  }
  return storeInitialization;
};

/**
 * Add vectors for a repository to its partitioned store.
 */
export const addVectors = async (
  repositoryId: string,
  documents: VectorDocument[],
  metadata?: Partial<RepositoryMetadata>
): Promise<void> => {
  await initializeStore();

  if (documents.some((document) => document.repositoryId !== repositoryId)) {
    throw new Error("Every vector must belong to the supplied repositoryId");
  }

  const invalidDimension = documents.find(
    (document) => document.embedding.length !== EMBEDDING_DIMENSIONS
  );

  if (invalidDimension) {
    throw new Error(
      `Invalid embedding dimensions. Expected ${EMBEDDING_DIMENSIONS}, received ${invalidDimension.embedding.length} for ${invalidDimension.path} chunk ${invalidDimension.chunkIndex}.`
    );
  }

  const chunks: StoredChunk[] = documents.map((doc) => ({
    id: doc.id,
    repositoryId: doc.repositoryId,
    path: doc.path,
    content: doc.content,
    chunkIndex: doc.chunkIndex,
  }));

  const embeddings = documents.map((doc) => doc.embedding);

  const [owner, repo] = repositoryId.split("/");

  // Determine metadata
  const existingPartition = await loadRepositoryPartition(repositoryId);
  const existingMeta = existingPartition?.metadata;

  const repoMetadata: RepositoryMetadata = {
    repositoryId,
    owner: existingMeta?.owner || owner || "unknown",
    repo: existingMeta?.repo || repo || repositoryId,
    defaultBranch: existingMeta?.defaultBranch || "main",
    commitSha: existingMeta?.commitSha || "unknown",
    indexedAt: new Date().toISOString(),
    fileCount: new Set(chunks.map((c) => c.path)).size,
    chunkCount: chunks.length,
    vectorCount: embeddings.length,
    indexVersion: 6,
    ...existingMeta,
    ...metadata,
  };

  await saveRepositoryPartition(
    repoMetadata,
    chunks,
    embeddings,
    EMBEDDING_DIMENSIONS
  );

  console.log(
    `Stored ${documents.length} vectors for repository ${repositoryId} in partitioned store.`
  );
};

/**
 * Return vector documents. If repositoryId is provided, loads only that repository.
 */
export const getVectors = async (
  repositoryId?: string
): Promise<VectorDocument[]> => {
  await initializeStore();

  if (repositoryId) {
    const partition = await loadRepositoryPartition(repositoryId);
    if (!partition) {
      return [];
    }

    const { chunks, vectors, dimensions } = partition;
    return chunks.map((chunk, index) => ({
      ...chunk,
      embedding: extractVectorFromFlat(vectors, index, dimensions),
    }));
  }

  // Load all repositories if no repositoryId specified
  const allPartitions = await listRepositoryPartitions();
  const allDocs: VectorDocument[] = [];

  for (const meta of allPartitions) {
    const partition = await loadRepositoryPartition(meta.repositoryId);
    if (partition) {
      const { chunks, vectors, dimensions } = partition;
      for (let i = 0; i < chunks.length; i++) {
        allDocs.push({
          ...chunks[i],
          embedding: extractVectorFromFlat(vectors, i, dimensions),
        });
      }
    }
  }

  return allDocs;
};

/**
 * Delete a repository's vector partition from disk and memory.
 */
export const deleteVectors = async (repositoryId: string): Promise<boolean> => {
  await initializeStore();
  return deleteRepositoryPartition(repositoryId);
};

/**
 * Access the raw partitioned index (chunks + Float32Array) for optimized search.
 */
export const getRepositoryVectorIndex = async (
  repositoryId: string
): Promise<StoredRepositoryIndex | undefined> => {
  await initializeStore();
  return loadRepositoryPartition(repositoryId);
};

/**
 * Files that are usually less useful for general repository questions.
 */
const getRetrievalPenalty = (path: string): number => {
  const normalizedPath = path.toLowerCase();
  let penalty = 0;

  if (normalizedPath.includes("__tests__/")) {
    penalty -= 0.08;
  }
  if (normalizedPath.includes("/tests/") || normalizedPath.includes("/test/")) {
    penalty -= 0.06;
  }
  if (normalizedPath.includes("/fixtures/")) {
    penalty -= 0.05;
  }
  if (normalizedPath.includes("/examples/")) {
    penalty -= 0.03;
  }
  if (normalizedPath.includes(".test.") || normalizedPath.includes(".spec.")) {
    penalty -= 0.07;
  }

  return penalty;
};

const escapeRegex = (value: string): string => {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
};

const QUERY_STOP_WORDS = new Set([
  "what", "does", "how", "where", "why", "when", "which", "who", "is", "are",
  "was", "were", "do", "did", "can", "could", "would", "should", "will", "the",
  "a", "an", "and", "or", "to", "of", "in", "on", "for", "from", "with",
  "about", "this", "that", "it", "its", "parameter", "parameters", "function",
  "functions", "method", "methods", "defined", "definition", "implementation",
  "implemented", "process", "processes", "pending", "update", "updates",
]);

const extractQueryIdentifiers = (query: string): string[] => {
  const matches = query.match(/[A-Za-z_$][\w$]*/g) ?? [];

  return Array.from(
    new Set(
      matches.filter((identifier) => {
        const normalized = identifier.toLowerCase();
        if (QUERY_STOP_WORDS.has(normalized)) {
          return false;
        }
        const looksLikeCodeIdentifier =
          /[A-Z]/.test(identifier) ||
          identifier.includes("_") ||
          identifier.includes("$");

        return looksLikeCodeIdentifier && identifier.length >= 3;
      })
    )
  );
};

const extractExplicitFunctionIdentifiers = (query: string): string[] => {
  const matches = query.match(/[A-Za-z_$][\w$]*\s*\(/g) ?? [];

  return Array.from(
    new Set(matches.map((value) => value.replace(/\s*\($/, "").trim()))
  );
};

const getQueryAwareAdjustment = (
  path: string,
  content: string,
  query: string
): number => {
  const normalizedPath = path.toLowerCase();
  const normalizedContent = content.toLowerCase();
  const normalizedQuery = query.toLowerCase();

  let adjustment = 0;

  // 1. Detect implementation-oriented questions
  const asksForImplementation =
    /\b(where|implement(?:ed|ation)?|source|defined|definition|function|internals?|internally|work|works|caller|callers)\b/.test(
      normalizedQuery
    );

  if (asksForImplementation) {
    const isCodeFile =
      /\.(?:[cm]?[jt]sx?|py|java|go|cpp|c|cs|rb|php|rs|swift|kt|kts)$/.test(
        normalizedPath
      );
    adjustment += isCodeFile ? 0.06 : -0.04;
  }

  // 2. Extract meaningful code identifiers
  const identifiers = extractQueryIdentifiers(query);
  const explicitFunctionIdentifiers = extractExplicitFunctionIdentifiers(query);
  const exactTargets = Array.from(
    new Set([...identifiers, ...explicitFunctionIdentifiers])
  );

  // 3. Exact identifier ranking
  for (const identifier of identifiers) {
    const token = identifier.toLowerCase();
    const escapedToken = escapeRegex(token);

    if (normalizedContent.includes(token)) {
      adjustment += 0.15;
    }
    if (normalizedPath.includes(token)) {
      adjustment += 0.15;
    }

    const functionDeclaration = new RegExp(
      `\\bfunction\\s+${escapedToken}\\s*\\(`,
      "i"
    );
    if (functionDeclaration.test(content)) {
      adjustment += 0.30;
    }

    const constFunctionDeclaration = new RegExp(
      `\\bconst\\s+${escapedToken}\\s*=\\s*(?:async\\s*)?\\(`,
      "i"
    );
    if (constFunctionDeclaration.test(content)) {
      adjustment += 0.25;
    }

    const constNamedFunctionDeclaration = new RegExp(
      `\\bconst\\s+${escapedToken}\\s*=\\s*function\\b`,
      "i"
    );
    if (constNamedFunctionDeclaration.test(content)) {
      adjustment += 0.25;
    }

    const asyncArrowDeclaration = new RegExp(
      `\\b${escapedToken}\\s*=\\s*async\\s*\\(`,
      "i"
    );
    if (asyncArrowDeclaration.test(content)) {
      adjustment += 0.25;
    }

    const methodDeclaration = new RegExp(
      `(?:^|[\\n,{;])\\s*${escapedToken}\\s*\\(`,
      "i"
    );
    if (methodDeclaration.test(content)) {
      adjustment += 0.18;
    }

    const exportedDeclaration = new RegExp(
      `\\bexport\\s+(?:async\\s+)?(?:function|const|let|var)\\s+${escapedToken}\\b`,
      "i"
    );
    if (exportedDeclaration.test(content)) {
      adjustment += 0.20;
    }
  }

  // 4. Explicit target protection
  if (exactTargets.length > 0) {
    const containsExactTarget = exactTargets.some(
      (target) =>
        normalizedContent.includes(target.toLowerCase()) ||
        normalizedPath.includes(target.toLowerCase())
    );

    if (containsExactTarget) {
      adjustment += 0.20;
    } else {
      adjustment -= 0.12;
    }
  }

  // 5. React-specific architecture signals
  if (
    normalizedQuery.includes("hook") ||
    normalizedQuery.includes("usestate") ||
    normalizedQuery.includes("useeffect")
  ) {
    if (normalizedPath.includes("reactfiberhooks")) {
      adjustment += 0.18;
    }
    if (normalizedPath.includes("reacthooks")) {
      adjustment += 0.10;
    }
    if (normalizedPath.includes("react-reconciler")) {
      adjustment += 0.06;
    }
    if (normalizedPath.includes("react-mcp-server")) {
      adjustment -= 0.10;
    }
  }

  // 6. React state/update questions
  const asksAboutState =
    normalizedQuery.includes("state") || normalizedQuery.includes("usestate");

  if (asksAboutState) {
    if (normalizedPath.includes("reactfiberhooks")) {
      adjustment += 0.12;
    }
    if (normalizedContent.includes("basicstatereducer")) {
      adjustment += 0.08;
    }
    if (normalizedContent.includes("mountstate")) {
      adjustment += 0.08;
    }
    if (normalizedContent.includes("updatestate")) {
      adjustment += 0.08;
    }
  }

  // 7. Effect questions
  const asksAboutEffect =
    normalizedQuery.includes("effect") || normalizedQuery.includes("useeffect");

  if (asksAboutEffect) {
    if (normalizedPath.includes("reactfiberhooks")) {
      adjustment += 0.12;
    }
    if (normalizedContent.includes("mounteffect")) {
      adjustment += 0.15;
    }
    if (normalizedContent.includes("updateeffect")) {
      adjustment += 0.08;
    }
  }

  // 8. Fiber questions
  if (normalizedQuery.includes("fiber")) {
    if (normalizedPath.includes("reactfiber")) {
      adjustment += 0.08;
    }
  }

  // 9. Penalize obviously low-value areas
  const lowValueAreas = [
    "react-mcp-server",
    "devtools-shell",
    "fixtures",
    "examples",
    "tests",
    "mocks",
  ];

  for (const area of lowValueAreas) {
    if (normalizedPath.includes(area)) {
      adjustment -= 0.05;
    }
  }

  return adjustment;
};

const hasStrongRepositoryTarget = (
  query: string,
  candidates: ScoredVectorDocument[]
): boolean => {
  const normalizedQuery = query.toLowerCase();
  const identifiers = extractQueryIdentifiers(query);
  const explicitFunctionIdentifiers = extractExplicitFunctionIdentifiers(query);
  const exactTargets = Array.from(
    new Set([...identifiers, ...explicitFunctionIdentifiers])
  );

  // Case 1: Explicit code identifier
  if (exactTargets.length > 0) {
    return candidates.some((candidate) => {
      const content = candidate.content.toLowerCase();
      const path = candidate.path.toLowerCase();

      return exactTargets.some((target) => {
        const normalizedTarget = target.toLowerCase();
        return (
          content.includes(normalizedTarget) || path.includes(normalizedTarget)
        );
      });
    });
  }

  // Case 2: Strong implementation terminology
  const asksForImplementation =
    /\b(where|source|defined|definition|implementation|implemented|caller|callers|internals?|internally)\b/.test(
      normalizedQuery
    );

  if (asksForImplementation) {
    return candidates.some((candidate) => candidate.score >= 0.60);
  }

  // Case 3: Explicit repository architecture terms
  const asksAboutReactInternals =
    /\b(fiber|reconciler|hook|hooks|reducer|dispatch|queue|lane|render phase|commit phase)\b/.test(
      normalizedQuery
    );

  if (asksAboutReactInternals) {
    return candidates.some(
      (candidate) =>
        candidate.score >= 0.70 &&
        (candidate.path.toLowerCase().includes("reactfiber") ||
          candidate.path.toLowerCase().includes("react-reconciler"))
    );
  }

  return false;
};

/**
 * Search repository vectors using the partitioned store and fast Float32Array cosine similarity.
 */
export const searchVectors = async (
  repositoryId: string,
  queryEmbedding: number[],
  limit = 8,
  query = ""
): Promise<ScoredVectorDocument[]> => {
  await initializeStore();

  if (queryEmbedding.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Invalid query embedding dimensions. Expected ${EMBEDDING_DIMENSIONS}, received ${queryEmbedding.length}.`
    );
  }

  const partition = await loadRepositoryPartition(repositoryId);
  if (!partition || partition.chunks.length === 0) {
    return [];
  }

  const { chunks, vectors, dimensions } = partition;
  const count = chunks.length;

  // 1. Generate candidate scores using fast Float32Array cosine similarity
  const candidates: ScoredVectorDocument[] = new Array(count);

  for (let i = 0; i < count; i++) {
    const chunk = chunks[i];
    const rawScore = fastCosineSimilarity(queryEmbedding, vectors, i, dimensions);

    const adjustedScore =
      rawScore +
      getRetrievalPenalty(chunk.path) +
      getQueryAwareAdjustment(chunk.path, chunk.content, query);

    candidates[i] = {
      ...chunk,
      embedding: extractVectorFromFlat(vectors, i, dimensions),
      score: adjustedScore,
      rawScore,
      similarity: rawScore,
    };
  }

  candidates.sort((a, b) => b.score - a.score);

  // 2. Minimum relevance threshold
  const MINIMUM_SCORE = 0.45;
  const filteredResults = candidates.filter(
    (document) => document.score >= MINIMUM_SCORE
  );

  // 3. Grounding gate
  const hasRepositoryTarget = hasStrongRepositoryTarget(query, filteredResults);
  if (!hasRepositoryTarget) {
    return [];
  }

  // 4. Return best results
  return filteredResults.slice(0, limit).map(({ rawScore, ...document }) => document);
};