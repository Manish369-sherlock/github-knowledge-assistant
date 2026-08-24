import { GoogleGenAI } from "@google/genai";

const apiKey = process.env.GEMINI_API_KEY;

if (!apiKey) {
  throw new Error("GEMINI_API_KEY is not configured");
}

const ai = new GoogleGenAI({
  apiKey,
});

interface ContextChunk {
  path: string;
  chunkIndex: number;
  content: string;
  score: number;
}

interface ConversationMessage {
  role: "user" | "assistant";
  content: string;
}

export const generateRepositoryAnswer = async (
  question: string,
  chunks: ContextChunk[],
  conversationHistory: ConversationMessage[] = []
): Promise<string> => {
  if (chunks.length === 0) {
    return "I could not find relevant information in the repository.";
  }

  const context = chunks
    .map(
      (chunk, index) =>
        `--- Context ${index + 1} ---
File: ${chunk.path}
Chunk: ${chunk.chunkIndex}
Similarity: ${chunk.score.toFixed(4)}

${chunk.content}`
    )
    .join("\n\n");

  const conversation = conversationHistory.length
    ? conversationHistory
        .map(
          (message) =>
            `${message.role === "user" ? "User" : "Assistant"}: ${
              message.content
            }`
        )
        .join("\n")
    : "No previous conversation.";

  const prompt = `
You are a GitHub repository code assistant.

Your job is to answer questions about the indexed GitHub repository.

IMPORTANT RULES:

1. Use ONLY the repository context provided below for repository-specific facts.
2. Do not invent files, functions, classes, APIs, database technologies, or architecture.
3. If the repository context does not contain enough information, clearly say that the information is not available in the indexed context.
4. Use the previous conversation only to understand references such as:
   - "it"
   - "that"
   - "this"
   - "where is it implemented?"
   - "how does it work?"
   - "what about that?"
5. Do not treat previous assistant answers as repository evidence.
6. Repository context is the authoritative source for repository facts.
7. Mention relevant file paths when useful.
8. Give a concise but technically useful answer.
9. If the user asks a follow-up question, connect it to the previous conversation when appropriate.

Previous conversation:
${conversation}

Current user question:
${question}

Repository context:
${context}

Answer the current question using the repository context.
`;

  const response = await ai.models.generateContent({
    model: "gemini-3.6-flash",
    contents: prompt,
  });

  return response.text ?? "Unable to generate an answer.";
};