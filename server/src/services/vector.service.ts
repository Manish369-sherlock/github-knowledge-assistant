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

export interface VectorDocument {
  id: string;
  repositoryId: string;
  path: string;
  content: string;
  chunkIndex: number;
  embedding: number[];
}

export interface ScoredVectorDocument
  extends VectorDocument {
  score: number;
  rawScore?: number;
}

// Xenova/all-MiniLM-L6-v2 produces
// 384-dimensional vectors.
export const EMBEDDING_DIMENSIONS = 384;

const dataDirectory = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../data"
);

const vectorStorePath = join(
  dataDirectory,
  "vectors.json"
);

let vectorStore: VectorDocument[] = [];

let storeInitialization:
  | Promise<void>
  | undefined;

/**
 * Validate a stored vector document.
 */
const isVectorDocument = (
  value: unknown
): value is VectorDocument => {
  if (
    !value ||
    typeof value !== "object"
  ) {
    return false;
  }

  const document =
    value as Partial<VectorDocument>;

  return (
    typeof document.id === "string" &&
    typeof document.repositoryId === "string" &&
    typeof document.path === "string" &&
    typeof document.content === "string" &&
    typeof document.chunkIndex === "number" &&
    Array.isArray(document.embedding) &&
    document.embedding.every(
      (item) => typeof item === "number"
    )
  );
};

/**
 * Load the persistent vector store.
 */
const initializeStore = async () => {
  if (!storeInitialization) {
    storeInitialization = (async () => {
      try {
        const storedVectors: unknown =
          JSON.parse(
            await readFile(
              vectorStorePath,
              "utf-8"
            )
          );

        if (
          !Array.isArray(storedVectors) ||
          !storedVectors.every(
            isVectorDocument
          )
        ) {
          throw new Error(
            "Vector store contains invalid data"
          );
        }

        /**
         * Reject old Gemini vectors.
         *
         * Gemini embeddings previously used a different
         * dimensionality. The current local model uses 384.
         */
        const invalidDimension =
          storedVectors.find(
            (document) =>
              document.embedding.length !==
              EMBEDDING_DIMENSIONS
          );

        if (invalidDimension) {
          console.warn(
            `Existing vector store contains vectors that are not ${EMBEDDING_DIMENSIONS}-dimensional.`
          );

          console.warn(
            "The old vector store will be ignored. A new local-embedding index will be created."
          );

          vectorStore = [];
          return;
        }

        vectorStore = storedVectors;

        console.log(
          `Loaded ${vectorStore.length} vectors from local vector store.`
        );
      } catch (error) {
        const isMissingFile =
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT";

        if (!isMissingFile) {
          storeInitialization =
            undefined;

          throw error;
        }

        console.log(
          "No existing vector store found. A new index will be created."
        );
      }
    })();
  }

  return storeInitialization;
};

/**
 * Persist vectors safely using a temporary file.
 */
const persistStore = async () => {
  await mkdir(dataDirectory, {
    recursive: true,
  });

  const temporaryPath =
    `${vectorStorePath}.tmp`;

  await writeFile(
    temporaryPath,
    JSON.stringify(vectorStore),
    "utf-8"
  );

  await rename(
    temporaryPath,
    vectorStorePath
  );
};

/**
 * Add vectors for a repository.
 */
export const addVectors = async (
  repositoryId: string,
  documents: VectorDocument[]
) => {
  await initializeStore();

  if (
    documents.some(
      (document) =>
        document.repositoryId !==
        repositoryId
    )
  ) {
    throw new Error(
      "Every vector must belong to the supplied repositoryId"
    );
  }

  const invalidDimension =
    documents.find(
      (document) =>
        document.embedding.length !==
        EMBEDDING_DIMENSIONS
    );

  if (invalidDimension) {
    throw new Error(
      `Invalid embedding dimensions. Expected ${EMBEDDING_DIMENSIONS}, received ${invalidDimension.embedding.length} for ${invalidDimension.path} chunk ${invalidDimension.chunkIndex}.`
    );
  }

  vectorStore = [
    ...vectorStore.filter(
      (document) =>
        document.repositoryId !==
        repositoryId
    ),
    ...documents,
  ];

  await persistStore();

  console.log(
    `Stored ${documents.length} vectors for repository ${repositoryId}.`
  );
};

/**
 * Return vectors.
 */
export const getVectors = async (
  repositoryId?: string
) => {
  await initializeStore();

  return repositoryId
    ? vectorStore.filter(
        (document) =>
          document.repositoryId ===
          repositoryId
      )
    : vectorStore;
};

/**
 * Calculate cosine similarity.
 */
const cosineSimilarity = (
  a: number[],
  b: number[]
): number => {
  if (a.length !== b.length) {
    throw new Error(
      `Vectors must have the same dimensions. Received ${a.length} and ${b.length}.`
    );
  }

  let dotProduct = 0;
  let magnitudeA = 0;
  let magnitudeB = 0;

  for (
    let i = 0;
    i < a.length;
    i++
  ) {
    dotProduct +=
      a[i] * b[i];

    magnitudeA +=
      a[i] * a[i];

    magnitudeB +=
      b[i] * b[i];
  }

  if (
    magnitudeA === 0 ||
    magnitudeB === 0
  ) {
    return 0;
  }

  return (
    dotProduct /
    (
      Math.sqrt(magnitudeA) *
      Math.sqrt(magnitudeB)
    )
  );
};

/**
 * Files that are usually less useful for
 * general repository questions.
 *
 * We do not permanently exclude them.
 * We only apply a retrieval penalty.
 */
const getRetrievalPenalty = (
  path: string
): number => {
  const normalizedPath =
    path.toLowerCase();

  let penalty = 0;

  if (
    normalizedPath.includes(
      "__tests__/"
    )
  ) {
    penalty -= 0.08;
  }

  if (
    normalizedPath.includes(
      "/tests/"
    ) ||
    normalizedPath.includes(
      "/test/"
    )
  ) {
    penalty -= 0.06;
  }

  if (
    normalizedPath.includes(
      "/fixtures/"
    )
  ) {
    penalty -= 0.05;
  }

  if (
    normalizedPath.includes(
      "/examples/"
    )
  ) {
    penalty -= 0.03;
  }

  if (
    normalizedPath.includes(
      ".test."
    ) ||
    normalizedPath.includes(
      ".spec."
    )
  ) {
    penalty -= 0.07;
  }

  return penalty;
};

/**
 * Escape a string before using it inside
 * a dynamic regular expression.
 */
const escapeRegex = (
  value: string
): string => {
  return value.replace(
    /[.*+?^${}()|[\]\\]/g,
    "\\$&"
  );
};

/**
 * Words that are common in natural-language
 * questions and should not be treated as
 * code identifiers.
 *
 * Important:
 * We only use these for ranking signals.
 * They are NOT removed from the semantic query.
 */
const QUERY_STOP_WORDS = new Set([
  "what",
  "does",
  "how",
  "where",
  "why",
  "when",
  "which",
  "who",
  "is",
  "are",
  "was",
  "were",
  "do",
  "did",
  "can",
  "could",
  "would",
  "should",
  "will",
  "the",
  "a",
  "an",
  "and",
  "or",
  "to",
  "of",
  "in",
  "on",
  "for",
  "from",
  "with",
  "about",
  "this",
  "that",
  "it",
  "its",
  "parameter",
  "parameters",
  "function",
  "functions",
  "method",
  "methods",
  "defined",
  "definition",
  "implementation",
  "implemented",
  "process",
  "processes",
  "pending",
  "update",
  "updates",
]);

/**
 * Extract code-like identifiers from a query.
 *
 * Examples:
 *
 * "Where is updateReducerImpl defined?"
 * -> ["updateReducerImpl"]
 *
 * "What does mountState do?"
 * -> ["mountState"]
 *
 * "How does useState work?"
 * -> ["useState"]
 */
const extractQueryIdentifiers = (
  query: string
): string[] => {
  const matches =
    query.match(
      /[A-Za-z_$][\w$]*/g
    ) ?? [];

  return Array.from(
    new Set(
      matches.filter(
        (identifier) => {
          const normalized =
            identifier.toLowerCase();

          if (
            QUERY_STOP_WORDS.has(
              normalized
            )
          ) {
            return false;
          }

          /**
           * Code identifiers commonly contain:
           *
           * - camelCase
           * - PascalCase
           * - $
           * - _
           *
           * We intentionally require one of these
           * code-like characteristics.
           */
          const looksLikeCodeIdentifier =
            /[A-Z]/.test(identifier) ||
            identifier.includes("_") ||
            identifier.includes("$");

          return (
            looksLikeCodeIdentifier &&
            identifier.length >= 3
          );
        }
      )
    )
  );
};

/**
 * Extract explicitly referenced function-like
 * identifiers.
 *
 * Example:
 *
 * "What does updateReducerImpl() do?"
 * -> ["updateReducerImpl"]
 */
const extractExplicitFunctionIdentifiers = (
  query: string
): string[] => {
  const matches =
    query.match(
      /[A-Za-z_$][\w$]*\s*\(/g
    ) ?? [];

  return Array.from(
    new Set(
      matches.map(
        (value) =>
          value
            .replace(
              /\s*\($/,
              ""
            )
            .trim()
      )
    )
  );
};

/**
 * Query-aware ranking adjustment.
 *
 * Semantic similarity remains the primary signal.
 *
 * Additional signals improve exact-code retrieval:
 *
 * - exact identifiers
 * - exact file names
 * - function definitions
 * - method definitions
 * - exported declarations
 * - React architecture
 * - implementation-oriented questions
 * - state/effect/Fiber signals
 */
const getQueryAwareAdjustment = (
  path: string,
  content: string,
  query: string
): number => {
  const normalizedPath =
    path.toLowerCase();

  const normalizedContent =
    content.toLowerCase();

  const normalizedQuery =
    query.toLowerCase();

  let adjustment = 0;

  // --------------------------------------------------
  // 1. Detect implementation-oriented questions
  // --------------------------------------------------

  const asksForImplementation =
    /\b(where|implement(?:ed|ation)?|source|defined|definition|function|internals?|internally|work|works|caller|callers)\b/
      .test(normalizedQuery);

  if (asksForImplementation) {
    const isCodeFile =
      /\.(?:[cm]?[jt]sx?|py|java|go|cpp|c|cs|rb|php|rs|swift|kt|kts)$/
        .test(normalizedPath);

    adjustment +=
      isCodeFile
        ? 0.06
        : -0.04;
  }

  // --------------------------------------------------
  // 2. Extract meaningful code identifiers
  // --------------------------------------------------

  const identifiers =
    extractQueryIdentifiers(query);

  const explicitFunctionIdentifiers =
    extractExplicitFunctionIdentifiers(
      query
    );

  const exactTargets =
    Array.from(
      new Set([
        ...identifiers,
        ...explicitFunctionIdentifiers,
      ])
    );

  // --------------------------------------------------
  // 3. Exact identifier ranking
  // --------------------------------------------------

  for (
    const identifier of identifiers
  ) {
    const token =
      identifier.toLowerCase();

    const escapedToken =
      escapeRegex(token);

    // Exact identifier in content
    if (
      normalizedContent.includes(
        token
      )
    ) {
      adjustment += 0.15;
    }

    // Exact identifier in path
    if (
      normalizedPath.includes(
        token
      )
    ) {
      adjustment += 0.15;
    }

    // function updateReducerImpl(...)
    const functionDeclaration =
      new RegExp(
        `\\bfunction\\s+${escapedToken}\\s*\\(`,
        "i"
      );

    if (
      functionDeclaration.test(
        content
      )
    ) {
      adjustment += 0.30;
    }

    // const updateReducerImpl = (...)
    const constFunctionDeclaration =
      new RegExp(
        `\\bconst\\s+${escapedToken}\\s*=\\s*(?:async\\s*)?\\(`,
        "i"
      );

    if (
      constFunctionDeclaration.test(
        content
      )
    ) {
      adjustment += 0.25;
    }

    // const updateReducerImpl = function (...)
    const constNamedFunctionDeclaration =
      new RegExp(
        `\\bconst\\s+${escapedToken}\\s*=\\s*function\\b`,
        "i"
      );

    if (
      constNamedFunctionDeclaration.test(
        content
      )
    ) {
      adjustment += 0.25;
    }

    // updateReducerImpl = async (...)
    const asyncArrowDeclaration =
      new RegExp(
        `\\b${escapedToken}\\s*=\\s*async\\s*\\(`,
        "i"
      );

    if (
      asyncArrowDeclaration.test(
        content
      )
    ) {
      adjustment += 0.25;
    }

    // Class/object method
    const methodDeclaration =
      new RegExp(
        `(?:^|[\\n,{;])\\s*${escapedToken}\\s*\\(`,
        "i"
      );

    if (
      methodDeclaration.test(
        content
      )
    ) {
      adjustment += 0.18;
    }

    // Exported declaration
    const exportedDeclaration =
      new RegExp(
        `\\bexport\\s+(?:async\\s+)?(?:function|const|let|var)\\s+${escapedToken}\\b`,
        "i"
      );

    if (
      exportedDeclaration.test(
        content
      )
    ) {
      adjustment += 0.20;
    }
  }

  // --------------------------------------------------
  // 4. Explicit target protection
  // --------------------------------------------------

  if (
    exactTargets.length > 0
  ) {
    const containsExactTarget =
      exactTargets.some(
        (target) =>
          normalizedContent.includes(
            target.toLowerCase()
          ) ||
          normalizedPath.includes(
            target.toLowerCase()
          )
      );

    if (
      containsExactTarget
    ) {
      adjustment += 0.20;
    } else {
      /**
       * Do not completely eliminate surrounding
       * context, but make non-target chunks less
       * competitive.
       */
      adjustment -= 0.12;
    }
  }

  // --------------------------------------------------
  // 5. React-specific architecture signals
  // --------------------------------------------------

  if (
    normalizedQuery.includes(
      "hook"
    ) ||
    normalizedQuery.includes(
      "usestate"
    ) ||
    normalizedQuery.includes(
      "useeffect"
    )
  ) {
    // Actual Fiber hook implementation.
    if (
      normalizedPath.includes(
        "reactfiberhooks"
      )
    ) {
      adjustment += 0.18;
    }

    // Public React Hooks API.
    if (
      normalizedPath.includes(
        "reacthooks"
      )
    ) {
      adjustment += 0.10;
    }

    // Reconciler is highly relevant
    // to internal hook implementation.
    if (
      normalizedPath.includes(
        "react-reconciler"
      )
    ) {
      adjustment += 0.06;
    }

    // MCP server files are generally
    // not the implementation of hooks.
    if (
      normalizedPath.includes(
        "react-mcp-server"
      )
    ) {
      adjustment -= 0.10;
    }
  }

  // --------------------------------------------------
  // 6. React state/update questions
  // --------------------------------------------------

  const asksAboutState =
    normalizedQuery.includes(
      "state"
    ) ||
    normalizedQuery.includes(
      "usestate"
    );

  if (asksAboutState) {
    if (
      normalizedPath.includes(
        "reactfiberhooks"
      )
    ) {
      adjustment += 0.12;
    }

    if (
      normalizedContent.includes(
        "basicstatereducer"
      )
    ) {
      adjustment += 0.08;
    }

    if (
      normalizedContent.includes(
        "mountstate"
      )
    ) {
      adjustment += 0.08;
    }

    if (
      normalizedContent.includes(
        "updatestate"
      )
    ) {
      adjustment += 0.08;
    }
  }

  // --------------------------------------------------
  // 7. Effect questions
  // --------------------------------------------------

  const asksAboutEffect =
    normalizedQuery.includes(
      "effect"
    ) ||
    normalizedQuery.includes(
      "useeffect"
    );

  if (asksAboutEffect) {
    if (
      normalizedPath.includes(
        "reactfiberhooks"
      )
    ) {
      adjustment += 0.12;
    }

    if (
      normalizedContent.includes(
        "mounteffect"
      )
    ) {
      adjustment += 0.15;
    }

    if (
      normalizedContent.includes(
        "updateeffect"
      )
    ) {
      adjustment += 0.08;
    }
  }

  // --------------------------------------------------
  // 8. Fiber questions
  // --------------------------------------------------

  if (
    normalizedQuery.includes(
      "fiber"
    )
  ) {
    if (
      normalizedPath.includes(
        "reactfiber"
      )
    ) {
      adjustment += 0.08;
    }
  }

  // --------------------------------------------------
  // 9. Penalize obviously low-value areas
  // --------------------------------------------------

  const lowValueAreas = [
    "react-mcp-server",
    "devtools-shell",
    "fixtures",
    "examples",
    "tests",
    "mocks",
  ];

  for (
    const area of lowValueAreas
  ) {
    if (
      normalizedPath.includes(
        area
      )
    ) {
      adjustment -= 0.05;
    }
  }

  return adjustment;
};

/**
 * Determine whether the query has a strong
 * repository/code target.
 *
 * This is intentionally conservative.
 *
 * The purpose is NOT to decide whether the question
 * is generally about React.
 *
 * The purpose is to decide whether we have enough
 * evidence that the answer should be grounded in
 * repository content.
 */
const hasStrongRepositoryTarget = (
  query: string,
  candidates: ScoredVectorDocument[]
): boolean => {
  const normalizedQuery =
    query.toLowerCase();

  const identifiers =
    extractQueryIdentifiers(query);

  const explicitFunctionIdentifiers =
    extractExplicitFunctionIdentifiers(
      query
    );

  const exactTargets =
    Array.from(
      new Set([
        ...identifiers,
        ...explicitFunctionIdentifiers,
      ])
    );

  // --------------------------------------------------
  // Case 1: Explicit code identifier
  // --------------------------------------------------
  //
  // Example:
  //
  // "Where is updateReducerImpl defined?"
  //
  // If the identifier actually occurs in the
  // repository candidate content/path, we have
  // strong evidence.
  // --------------------------------------------------

  if (
    exactTargets.length > 0
  ) {
    return candidates.some(
      (candidate) => {
        const content =
          candidate.content.toLowerCase();

        const path =
          candidate.path.toLowerCase();

        return exactTargets.some(
          (target) => {
            const normalizedTarget =
              target.toLowerCase();

            return (
              content.includes(
                normalizedTarget
              ) ||
              path.includes(
                normalizedTarget
              )
            );
          }
        );
      }
    );
  }

  // --------------------------------------------------
  // Case 2: Strong implementation terminology
  // --------------------------------------------------
  //
  // These questions can be repository-grounded
  // even without a camelCase identifier.
  //
  // Examples:
  //
  // "Where is the reducer implementation?"
  // "Which file contains the hook implementation?"
  // "Where are callers defined?"
  // --------------------------------------------------

  const asksForImplementation =
    /\b(where|source|defined|definition|implementation|implemented|caller|callers|internals?|internally)\b/
      .test(normalizedQuery);

  if (
    asksForImplementation
  ) {
    return candidates.some(
      (candidate) =>
        candidate.score >= 0.60
    );
  }

  // --------------------------------------------------
  // Case 3: Explicit repository architecture terms
  // --------------------------------------------------
  //
  // Questions about concrete React internals can
  // be grounded if retrieval is sufficiently strong.
  // --------------------------------------------------

  const asksAboutReactInternals =
    /\b(fiber|reconciler|hook|hooks|reducer|dispatch|queue|lane|render phase|commit phase)\b/
      .test(normalizedQuery);

  if (
    asksAboutReactInternals
  ) {
    return candidates.some(
      (candidate) =>
        candidate.score >= 0.70 &&
        (
          candidate.path
            .toLowerCase()
            .includes(
              "reactfiber"
            ) ||
          candidate.path
            .toLowerCase()
            .includes(
              "react-reconciler"
            )
        )
    );
  }

  // --------------------------------------------------
  // General conceptual questions are NOT considered
  // repository-grounded automatically.
  // --------------------------------------------------

  return false;
};

/**
 * Search repository vectors.
 *
 * Ranking:
 *
 * 1. Semantic similarity
 * 2. Exact identifier matches
 * 3. Function/method definitions
 * 4. Relevant source files
 * 5. Architecture signals
 * 6. Retrieval penalties
 *
 * Grounding:
 *
 * Results are returned only when there is sufficient
 * evidence that the query can be answered from the
 * indexed repository.
 */
export const searchVectors = async (
  repositoryId: string,
  queryEmbedding: number[],
  limit = 8,
  query = ""
): Promise<ScoredVectorDocument[]> => {
  await initializeStore();

  if (
    queryEmbedding.length !==
    EMBEDDING_DIMENSIONS
  ) {
    throw new Error(
      `Invalid query embedding dimensions. Expected ${EMBEDDING_DIMENSIONS}, received ${queryEmbedding.length}.`
    );
  }

  // --------------------------------------------------
  // 1. Generate candidate scores
  // --------------------------------------------------

  const candidates = vectorStore
    .filter(
      (document) =>
        document.repositoryId ===
        repositoryId
    )
    .map((document) => {
      const rawScore =
        cosineSimilarity(
          queryEmbedding,
          document.embedding
        );

      const adjustedScore =
        rawScore +
        getRetrievalPenalty(
          document.path
        ) +
        getQueryAwareAdjustment(
          document.path,
          document.content,
          query
        );

      return {
        ...document,
        score: adjustedScore,
        rawScore,
      };
    })
    .sort(
      (a, b) =>
        b.score - a.score
    );

  // --------------------------------------------------
  // 2. Minimum relevance threshold
  // --------------------------------------------------

  const MINIMUM_SCORE = 0.45;

  const filteredResults =
    candidates.filter(
      (document) =>
        document.score >=
        MINIMUM_SCORE
    );

  // --------------------------------------------------
  // 3. Grounding gate
  // --------------------------------------------------
  //
  // IMPORTANT:
  //
  // We intentionally do NOT use:
  //
  // candidates.slice(0, 1)
  //
  // as a fallback.
  //
  // Doing that allows a semantically similar but
  // unrelated document to become evidence.
  // --------------------------------------------------

  const hasRepositoryTarget =
    hasStrongRepositoryTarget(
      query,
      filteredResults
    );

  if (
    !hasRepositoryTarget
  ) {
    return [];
  }

  // --------------------------------------------------
  // 4. Return best results
  // --------------------------------------------------

  return filteredResults
    .slice(0, limit)
    .map(
      ({
        rawScore,
        ...document
      }) => document
    );
};