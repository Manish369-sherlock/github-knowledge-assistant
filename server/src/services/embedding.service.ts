import { pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";

const MODEL_NAME = "Xenova/all-MiniLM-L6-v2";

export const EMBEDDING_DIMENSIONS = 384;
export const MAX_MODEL_TOKENS = 256;

let embeddingPipeline: Promise<FeatureExtractionPipeline> | undefined;

export const getEmbeddingPipeline = async (): Promise<FeatureExtractionPipeline> => {
  if (!embeddingPipeline) {
    console.log(
      `Loading local embedding model: ${MODEL_NAME}`
    );

    embeddingPipeline = pipeline(
      "feature-extraction",
      MODEL_NAME
    ) as Promise<FeatureExtractionPipeline>;

    await embeddingPipeline;

    console.log(
      "Local embedding model loaded successfully"
    );
  }

  return embeddingPipeline;
};

/**
 * Count the exact number of tokens in a string using the model's tokenizer.
 */
export const countTokens = async (text: string): Promise<number> => {
  const extractor = await getEmbeddingPipeline();
  const tokenizer = (extractor as any).tokenizer;

  if (typeof tokenizer === "function") {
    const encoded = tokenizer(text);
    return encoded.input_ids?.data?.length ?? encoded.input_ids?.length ?? 0;
  }

  // Fallback approximation if tokenizer is unavailable
  return Math.ceil(text.length / 4);
};

/**
 * Generate an embedding vector for a single text string (e.g. a search query).
 */
export const generateEmbedding = async (
  text: string
): Promise<number[]> => {
  const extractor = await getEmbeddingPipeline();

  const output = await extractor(text, {
    pooling: "mean",
    normalize: true,
  });

  const embedding = Array.from(output.data as Float32Array);

  if (embedding.length === 0) {
    throw new Error(
      "Local embedding model returned an empty embedding"
    );
  }

  return embedding;
};

/**
 * Generate normalized embeddings for a batch of text strings efficiently.
 */
export const generateBatchEmbeddings = async (
  texts: string[],
  batchSize = 16
): Promise<number[][]> => {
  if (texts.length === 0) {
    return [];
  }

  const extractor = await getEmbeddingPipeline();
  const allEmbeddings: number[][] = [];

  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize);

    const output = await extractor(batch, {
      pooling: "mean",
      normalize: true,
    });

    const data = output.data as Float32Array;

    for (let b = 0; b < batch.length; b++) {
      const start = b * EMBEDDING_DIMENSIONS;
      const end = start + EMBEDDING_DIMENSIONS;
      const vector = Array.from(data.slice(start, end));

      if (vector.length !== EMBEDDING_DIMENSIONS) {
        throw new Error(
          `Expected ${EMBEDDING_DIMENSIONS} dimensions, received ${vector.length}`
        );
      }

      allEmbeddings.push(vector);
    }
  }

  return allEmbeddings;
};