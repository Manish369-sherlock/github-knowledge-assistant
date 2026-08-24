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
}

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

        vectorStore = storedVectors;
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
      }
    })();
  }

  return storeInitialization;
};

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

  vectorStore = [
    ...vectorStore.filter(
      (document) =>
        document.repositoryId !==
        repositoryId
    ),
    ...documents,
  ];

  await persistStore();
};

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

const cosineSimilarity = (
  a: number[],
  b: number[]
): number => {
  if (a.length !== b.length) {
    throw new Error(
      "Vectors must have the same dimensions"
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
    dotProduct += a[i] * b[i];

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

/*
 * Files that are usually less useful for
 * general repository questions.
 *
 * We do NOT permanently exclude them.
 * We only apply a small retrieval penalty.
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

export const searchVectors = async (
  repositoryId: string,
  queryEmbedding: number[],
  limit = 5
): Promise<ScoredVectorDocument[]> => {
  await initializeStore();

  /*
   * Initial candidate pool.
   *
   * We retrieve more candidates than the final
   * limit so that noisy files can be penalized
   * without losing good results.
   */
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

  /*
   * Only return reasonably relevant results.
   *
   * 0.45 is intentionally conservative enough
   * to prevent completely unrelated chunks from
   * reaching Gemini.
   */
  const MINIMUM_SCORE = 0.45;

  const filteredResults =
    candidates.filter(
      (document) =>
        document.score >=
        MINIMUM_SCORE
    );

  /*
   * If the threshold removes everything,
   * return the best result rather than producing
   * an empty answer unnecessarily.
   */
  const finalResults =
    filteredResults.length > 0
      ? filteredResults
      : candidates.slice(0, 1);

  return finalResults
    .slice(0, limit)
    .map(
      ({
        rawScore,
        ...document
      }) => document
    );
};