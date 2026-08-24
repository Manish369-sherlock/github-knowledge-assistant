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

export interface EmbeddedChunk
  extends Chunk {
  embedding: number[];
}

const CHUNK_SIZE = 1200;
const CHUNK_OVERLAP = 200;

export const chunkDocuments = (
  documents: Document[],
  repositoryId: string
): Chunk[] => {
  const chunks: Chunk[] = [];

  for (const document of documents) {
    const content =
      document.content.trim();

    if (!content) {
      continue;
    }

    let start = 0;
    let chunkIndex = 0;

    while (start < content.length) {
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

      start =
        end - CHUNK_OVERLAP;

      chunkIndex++;
    }
  }

  return chunks;
};

export const embedChunks = async (
  chunks: Chunk[]
): Promise<EmbeddedChunk[]> => {
  const embeddedChunks: EmbeddedChunk[] = [];

  for (const chunk of chunks) {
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
        `Embedded ${chunk.path} chunk ${chunk.chunkIndex}`
      );
    } catch (error) {
      console.error(
        `Failed to embed ${chunk.path} chunk ${chunk.chunkIndex}:`,
        error
      );
    }
  }

  return embeddedChunks;
};