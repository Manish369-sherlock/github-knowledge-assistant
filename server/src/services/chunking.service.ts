import { generateBatchEmbeddings, generateEmbedding } from "./embedding.service.js";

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

export interface ChunkingResult {
  chunks: Chunk[];
  isTruncated: boolean;
  totalGeneratedChunks: number;
  indexedChunks: number;
}

/**
 * Target character budget per chunk (~150-200 tokens, well within the 256-token model ceiling).
 */
export const TARGET_CHUNK_CHARS = 650;

/**
 * Target overlap character budget between contiguous chunks (~25-35 tokens).
 */
export const OVERLAP_CHARS = 100;

/**
 * Maximum indexed chunks per repository to prevent unbounded memory growth.
 */
export const MAX_CHUNKS_PER_REPOSITORY = 1200;

/**
 * Split a single document's text into line-aware chunks that fit within model token limits.
 */
export const chunkDocumentLines = (
  document: Document,
  repositoryId: string,
  targetChars = TARGET_CHUNK_CHARS,
  overlapChars = OVERLAP_CHARS
): Chunk[] => {
  const content = document.content.trim();
  if (!content) return [];

  const lines = content.split("\n");
  const chunks: Chunk[] = [];
  let currentLines: string[] = [];
  let currentChars = 0;
  let chunkIndex = 0;

  const pushCurrentChunk = () => {
    if (currentLines.length === 0) return;
    const chunkContent = currentLines.join("\n").trim();
    if (chunkContent.length > 0) {
      chunks.push({
        id: `${repositoryId}-${document.sha}-${chunkIndex}`,
        repositoryId,
        path: document.path,
        content: chunkContent,
        chunkIndex,
      });
      chunkIndex++;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Case 1: An unusually giant single line (e.g. minified code or long data string)
    if (line.length > targetChars) {
      pushCurrentChunk();
      currentLines = [];
      currentChars = 0;

      let start = 0;
      while (start < line.length) {
        const end = Math.min(start + targetChars, line.length);
        const sliceContent = line.slice(start, end).trim();
        if (sliceContent) {
          chunks.push({
            id: `${repositoryId}-${document.sha}-${chunkIndex}`,
            repositoryId,
            path: document.path,
            content: sliceContent,
            chunkIndex,
          });
          chunkIndex++;
        }
        if (end >= line.length) break;
        start = Math.max(end - overlapChars, start + 1);
      }
      continue;
    }

    // Case 2: Adding this line would exceed the target chunk size
    if (currentChars + line.length + 1 > targetChars && currentLines.length > 0) {
      pushCurrentChunk();

      // Collect trailing overlap lines from previous chunk
      const overlapLines: string[] = [];
      let overlapCount = 0;
      for (let j = currentLines.length - 1; j >= 0; j--) {
        const prevLine = currentLines[j];
        if (overlapCount + prevLine.length + 1 <= overlapChars) {
          overlapLines.unshift(prevLine);
          overlapCount += prevLine.length + 1;
        } else {
          break;
        }
      }

      currentLines = [...overlapLines, line];
      currentChars = currentLines.reduce((sum, l) => sum + l.length + 1, 0);
    } else {
      currentLines.push(line);
      currentChars += line.length + 1;
    }
  }

  pushCurrentChunk();
  return chunks;
};

/**
 * Chunk all documents with coverage and truncation metadata.
 */
export const chunkDocumentsWithStats = (
  documents: Document[],
  repositoryId: string,
  maxChunks = MAX_CHUNKS_PER_REPOSITORY
): ChunkingResult => {
  const allChunks: Chunk[] = [];
  let isTruncated = false;

  for (const document of documents) {
    const docChunks = chunkDocumentLines(document, repositoryId);

    for (const chunk of docChunks) {
      if (allChunks.length >= maxChunks) {
        isTruncated = true;
        console.warn(
          `Chunk limit reached (${maxChunks}). Subsequent chunks truncated.`
        );
        break;
      }
      allChunks.push(chunk);
    }

    if (isTruncated) {
      break;
    }
  }

  return {
    chunks: allChunks,
    isTruncated,
    totalGeneratedChunks: allChunks.length,
    indexedChunks: allChunks.length,
  };
};

/**
 * Chunk documents for repository indexing (backward compatible API).
 */
export const chunkDocuments = (
  documents: Document[],
  repositoryId: string
): Chunk[] => {
  return chunkDocumentsWithStats(documents, repositoryId).chunks;
};

/**
 * Generate embeddings for chunks using batched inference.
 */
export const embedChunks = async (
  chunks: Chunk[],
  batchSize = 16
): Promise<EmbeddedChunk[]> => {
  if (chunks.length === 0) {
    console.log("No chunks to embed.");
    return [];
  }

  console.log(
    `Starting batched local embedding for ${chunks.length} chunks (batch size: ${batchSize})...`
  );

  const texts = chunks.map((c) => c.content);
  const embeddings = await generateBatchEmbeddings(texts, batchSize);

  if (embeddings.length !== chunks.length) {
    throw new Error(
      `Embedding count mismatch: expected ${chunks.length}, received ${embeddings.length}`
    );
  }

  const embeddedChunks: EmbeddedChunk[] = chunks.map((chunk, i) => ({
    ...chunk,
    embedding: embeddings[i],
  }));

  console.log(
    `Local embedding completed: ${embeddedChunks.length}/${chunks.length} chunks`
  );

  return embeddedChunks;
};