import "dotenv/config";
import { generateEmbedding } from "./embedding.service.js";

const embedding = await generateEmbedding(
  "React is a JavaScript library for building user interfaces."
);

console.log("Embedding dimensions:", embedding.length);

console.log(
  "Embedding preview:",
  embedding.slice(0, 10)
);