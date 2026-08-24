import { generateEmbedding } from "./embedding.service.js";
import { searchVectors } from "./vector.service.js";

export const searchRepository = async (
  repositoryId: string,
  query: string,
  limit = 5
) => {
  const queryEmbedding =
    await generateEmbedding(query);

  const results =
    await searchVectors(
      repositoryId,
      queryEmbedding,
      limit
    );

  return results;
};