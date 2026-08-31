import { pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";

const MODEL_NAME = "Xenova/all-MiniLM-L6-v2";

let embeddingPipeline: Promise<FeatureExtractionPipeline> | undefined;

const getEmbeddingPipeline = async () => {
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