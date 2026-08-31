import { generateEmbedding } from "./embedding.service.js";

export interface Document {
  path: string;
  sha: string;
  size: number;
  content: string;
}

export interface Chunk {
  id: string;
  repositoryId: string;
  path: string;
  content: string;
  chunkIndex: number;
}

export interface EmbeddedChunk extends Chunk {
  embedding: number[];
}

/*
 * Larger chunks reduce the number of embedding operations
 * while still keeping enough context for repository search.
 */
const CHUNK_SIZE = 3000;
const CHUNK_OVERLAP = 300;

/*
 * Safety limit to prevent extremely large repositories
 * from consuming excessive memory and disk space.
 *
 * This is NOT related to an API quota because embeddings
 * are now generated locally.
 */
const MAX_CHUNKS_PER_REPOSITORY = 800;

export const chunkDocuments = (
  documents: Document[],
  repositoryId: string
): Chunk[] => {
  const chunks: Chunk[] = [];

  for (const document of documents) {
    const content = document.content.trim();

    if (!content) {
      continue;
    }

    let start = 0;
    let chunkIndex = 0;

    while (start < content.length) {
      if (
        chunks.length >=
        MAX_CHUNKS_PER_REPOSITORY
      ) {
        console.warn(
          `Chunk limit reached: ${MAX_CHUNKS_PER_REPOSITORY}`
        );

        return chunks;
      }

      const end = Math.min(
        start + CHUNK_SIZE,
        content.length
      );

      const chunkContent = content
        .slice(start, end)
        .trim();

      if (chunkContent) {
        chunks.push({
          id: `${repositoryId}-${document.sha}-${chunkIndex}`,
          repositoryId,
          path: document.path,
          content: chunkContent,
          chunkIndex,
        });
      }

      if (end >= content.length) {
        break;
      }

      start = Math.max(
        end - CHUNK_OVERLAP,
        start + 1
      );

      chunkIndex++;
    }
  }

  return chunks;
};

export const embedChunks = async (
  chunks: Chunk[]
): Promise<EmbeddedChunk[]> => {
  const embeddedChunks: EmbeddedChunk[] = [];

  console.log(
    `Starting local embedding for ${chunks.length} chunks...`
  );

  if (chunks.length === 0) {
    console.log("No chunks to embed.");
    return embeddedChunks;
  }

  for (
    let index = 0;
    index < chunks.length;
    index++
  ) {
    const chunk = chunks[index];

    try {
      const embedding =
        await generateEmbedding(
          chunk.content
        );

      embeddedChunks.push({
        ...chunk,
        embedding,
      });

      console.log(
        `Embedded ${index + 1}/${chunks.length}: ` +
          `${chunk.path} chunk ${chunk.chunkIndex}`
      );
    } catch (error) {
      throw new Error(
        `Failed to embed ${chunk.path} ` +
          `chunk ${chunk.chunkIndex}: ${
            error instanceof Error
              ? error.message
              : String(error)
          }`
      );
    }
  }

  console.log(
    `Local embedding completed: ` +
      `${embeddedChunks.length}/${chunks.length} chunks`
  );

  return embeddedChunks;
};