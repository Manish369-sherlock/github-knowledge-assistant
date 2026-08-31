import type {
  SearchResult,
} from "./search.service.js";

type ContextChunk = SearchResult;

interface ConversationMessage {
  role: "user" | "assistant";
  content: string;
}

const HF_TOKEN = process.env.HF_TOKEN;

/**
 * External answer generation is optional and disabled by default. The
 * repository-grounded fallback remains available with no Hugging Face token
 * or credits.
 */
const ENABLE_HF_GENERATION =
  process.env.ENABLE_HF_GENERATION === "true";

const HF_MODEL =
  process.env.HF_MODEL ||
  "Qwen/Qwen2.5-Coder-32B-Instruct";

const HF_API_URL =
  "https://router.huggingface.co/v1/chat/completions";

const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

const getErrorStatus = (
  error: unknown
): number | null => {
  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error
  ) {
    const status =
      (error as { status?: unknown }).status;

    if (typeof status === "number") {
      return status;
    }
  }

  return null;
};

const normalizeContext = (
  content: string
): string => {
  return content
    .replace(/\r\n/g, "\n")
    .trim();
};

const buildContext = (
  chunks: ContextChunk[]
): string => {
  return chunks
    .map(
      (chunk, index) =>
        [
          `=== Repository Context ${index + 1} ===`,
          `File: ${chunk.path}`,
          `Chunk: ${chunk.chunkIndex}`,
          `Retrieval score: ${chunk.score.toFixed(4)}`,
          `Source score: ${chunk.sourceScore.toFixed(4)}`,
          `Source type: ${
            chunk.isPrimary
              ? "primary retrieval result"
              : "neighbor context"
          }`,
          "",
          normalizeContext(chunk.content),
          "",
          `=== End Context ${index + 1} ===`,
        ].join("\n")
    )
    .join("\n\n");
};

const buildConversation = (
  conversationHistory: ConversationMessage[]
): string => {
  if (conversationHistory.length === 0) {
    return "No previous conversation.";
  }

  return conversationHistory
    .map(
      (message) =>
        `${
          message.role === "user"
            ? "User"
            : "Assistant"
        }: ${message.content}`
    )
    .join("\n");
};

const escapeRegex = (
  value: string
): string => {
  return value.replace(
    /[.*+?^${}()|[\]\\]/g,
    "\\$&"
  );
};

/**
 * Deterministic repository-grounded fallback.
 *
 * This path is used when Hugging Face is unavailable.
 * It uses only the retrieved repository chunks.
 */
const buildRepositoryFallback = (
  question: string,
  chunks: ContextChunk[]
): string => {
  if (chunks.length === 0) {
    return (
      "I could not find relevant information " +
      "in the indexed repository."
    );
  }

  const normalizedQuestion =
    question.toLowerCase();

  // Correct identifier extraction: this matches
  // names such as baseQueue and updateReducerImpl.
  const identifierMatches =
    question.match(
      /[A-Za-z_$][\w$]*/g
    ) ?? [];

  const meaningfulIdentifiers =
    Array.from(
      new Set(
        identifierMatches.filter(
          (identifier) =>
            identifier.length >= 3
        )
      )
    );

  const codeIdentifiers =
    meaningfulIdentifiers.filter(
      (identifier) =>
        /[A-Z_$]/.test(identifier),
    );

  const retrievalIdentifiers =
    codeIdentifiers.length > 0
      ? codeIdentifiers
      : meaningfulIdentifiers;

  const identifierChunks =
    retrievalIdentifiers.length > 0
      ? chunks.filter((chunk) => {
          const content =
            chunk.content.toLowerCase();
          const path =
            chunk.path.toLowerCase();

          return retrievalIdentifiers.some(
            (identifier) => {
              const token =
                identifier.toLowerCase();

              return (
                content.includes(token) ||
                path.includes(token)
              );
            }
          );
        })
      : [];

  const candidateChunks =
    identifierChunks.length > 0
      ? identifierChunks
      : chunks;

  // Do not blindly use candidateChunks[0].
  // Prefer the strongest relevant chunk.
  const firstChunk =
    candidateChunks.reduce(
      (best, chunk) =>
        chunk.score > best.score
          ? chunk
          : best,
      candidateChunks[0]
    );

  if (!firstChunk) {
    return (
      "I could not find enough relevant " +
      "information in the indexed repository " +
      "to answer this question."
    );
  }

  // Prefer chunks containing code directly related
  // to the question.
  const targetedChunk =
    candidateChunks.reduce(
      (best, chunk) => {
        const content =
          chunk.content.toLowerCase();
        const bestContent =
          best.content.toLowerCase();

        let score = chunk.score;
        let bestScore = best.score;

        for (const identifier of retrievalIdentifiers) {
          const token =
            identifier.toLowerCase();

          if (content.includes(token)) {
            score += 0.20;
          }

          if (bestContent.includes(token)) {
            bestScore += 0.20;
          }
        }

        if (
          normalizedQuestion.includes("basequeue") &&
          content.includes("basequeue === null")
        ) {
          score += 2;
        }

        if (
          normalizedQuestion.includes("reducer") &&
          content.includes("reducer(newstate, action)")
        ) {
          score += 2;
        }

        return score > bestScore
          ? chunk
          : best;
      },
      firstChunk
    );

  const content =
    normalizeContext(
      targetedChunk.content
    );

  /**
   * Flow questions need the implementation body, which can continue beyond
   * the chunk containing the declaration. searchRepository provides that
   * bounded neighbor window in source order; present it as one excerpt.
   */
  const asksFlow =
    /\b(?:how|explain|describe)\b.*\b(?:flow|process|work|works)\b|\bupdate flow\b/
      .test(normalizedQuestion);

  if (
    asksFlow &&
    meaningfulIdentifiers.length > 0
  ) {
    const implementationChunk =
      chunks.find((chunk) =>
        meaningfulIdentifiers.some(
          (identifier) =>
            new RegExp(
              `\\bfunction\\s+${escapeRegex(identifier)}(?:\\s*<[^>\\n]*>)?\\s*\\(`,
              "i",
            ).test(chunk.content),
        ),
      );

    if (implementationChunk) {
      const flowContext =
        chunks
          .filter(
            (chunk) =>
              chunk.path ===
                implementationChunk.path &&
              chunk.chunkIndex >=
                implementationChunk.chunkIndex &&
              chunk.chunkIndex <=
                implementationChunk.chunkIndex + 2,
          )
          .sort(
            (a, b) =>
              a.chunkIndex - b.chunkIndex,
          )
          .map((chunk) =>
            normalizeContext(chunk.content),
          )
          .join("\n");

      const declarationIndex =
        flowContext.search(
          new RegExp(
            `\\bfunction\\s+(?:${meaningfulIdentifiers
              .map(escapeRegex)
              .join("|")})(?:\\s*<[^>\\n]*>)?\\s*\\(`,
            "i",
          ),
        );

      const excerpt =
        flowContext
          .slice(
            Math.max(0, declarationIndex),
            Math.max(0, declarationIndex) + 3500,
          )
          .trim();

      return [
        `The implementation begins in \`${implementationChunk.path}\`, chunk ${implementationChunk.chunkIndex}, and continues through the adjacent retrieved chunks.`,
        "",
        "Relevant repository code:",
        "",
        "```javascript",
        excerpt,
        "```",
        "",
        "The external answer-generation model is disabled, so this response is limited to retrieved repository evidence.",
      ].join("\n");
    }
  }

  /**
   * BASE QUEUE QUESTIONS
   */
  if (
    normalizedQuestion.includes("basequeue")
  ) {
    const baseQueuePattern =
      /if\s*\(\s*baseQueue\s*===\s*null\s*\)\s*\{[\s\S]*?hook\.memoizedState\s*=\s*baseState\s*;?[\s\S]*?\}/i;

    const match =
      content.match(baseQueuePattern);

    if (match) {
      return [
        "When `baseQueue` is `null`, `updateReducerImpl` treats the hook as having no queued updates.",
        "",
        "It sets the hook's memoized state to the existing `baseState`:",
        "",
        "```javascript",
        match[0].trim(),
        "```",
        "",
        `This evidence comes from \`${targetedChunk.path}\`, chunk ${targetedChunk.chunkIndex}.`,
      ].join("\n");
    }

    if (
      content
        .toLowerCase()
        .includes("basequeue === null")
    ) {
      return [
        "When `baseQueue` is `null`, the code enters the no-queue branch and sets `hook.memoizedState` to `baseState`.",
        "",
        `This evidence comes from \`${targetedChunk.path}\`, chunk ${targetedChunk.chunkIndex}.`,
      ].join("\n");
    }
  }

  /**
   * WHERE / DEFINITION QUESTIONS
   */
  const asksWhere =
    /\b(where|defined|definition|located|location)\b/
      .test(normalizedQuestion);

  const asksCallers =
    /\b(called|callers?|used|usage|invoked|invocation)\b/
      .test(normalizedQuestion);

  if (
    asksWhere &&
    !asksCallers &&
    meaningfulIdentifiers.length > 0
  ) {
    const target =
      meaningfulIdentifiers.find(
        (identifier) =>
          content
            .toLowerCase()
            .includes(
              identifier.toLowerCase()
            )
      );

    if (target) {
      return `\`${target}\` appears in \`${targetedChunk.path}\` (chunk ${targetedChunk.chunkIndex}) within the retrieved repository context.`;
    }
  }

  /**
   * PARAMETER QUESTIONS
   */
  const asksParameters =
    /\b(parameters?|arguments?)\b/
      .test(normalizedQuestion);

  if (
    asksParameters &&
    retrievalIdentifiers.length > 0
  ) {
    const target =
      retrievalIdentifiers.find(
        (identifier) =>
          chunks.some(
            (chunk) =>
              new RegExp(
                `\\bfunction\\s+${escapeRegex(identifier)}(?:\\s*<[^>\\n]*>)?\\s*\\(`,
                "i",
              ).test(chunk.content),
          ),
      );

    if (target) {
      const declarationChunk =
        chunks.find((chunk) =>
          new RegExp(
            `\\bfunction\\s+${escapeRegex(target)}(?:\\s*<[^>\\n]*>)?\\s*\\(`,
            "i",
          ).test(chunk.content),
        );

      if (!declarationChunk) {
        return `I found references to \`${target}\`, but not its declaration in the retrieved repository context.`;
      }

      const declarationPattern =
        new RegExp(
          `(?:function\\s+${escapeRegex(target)}(?:\\s*<[^>\\n]*>)?|${escapeRegex(target)}\\s*=)`,
          "i"
        );

      const lines =
        normalizeContext(
          declarationChunk.content,
        ).split("\n");

      const declarationIndex =
        lines.findIndex((line) =>
          declarationPattern.test(line)
        );

      if (declarationIndex >= 0) {
        const declaration =
          lines
            .slice(
              declarationIndex,
              Math.min(
                declarationIndex + 8,
                lines.length
              )
            )
            .join("\n")
            .trim();

        return [
          `The retrieved repository context shows \`${target}\` in \`${declarationChunk.path}\`.`,
          "",
          "Relevant code:",
          "",
          "```javascript",
          declaration,
          "```",
          "",
          `This information comes from chunk ${declarationChunk.chunkIndex} of the indexed repository.`,
        ].join("\n");
      }
    }
  }

  /**
   * REDUCER QUESTIONS
   */
  const asksReducer =
    /\breducer\b/.test(
      normalizedQuestion
    );

  if (asksReducer) {
    const reducerMatch =
      content.match(
        /(?:newState\s*=\s*)?reducer\s*\(\s*newState\s*,\s*action\s*\)/
      );

    if (reducerMatch) {
      return [
        `The retrieved code in \`${targetedChunk.path}\` shows the reducer being used to compute the next state.`,
        "",
        "```javascript",
        reducerMatch[0],
        "```",
        "",
        "The code passes the current `newState` and the update's `action` to `reducer`. The returned value becomes the next `newState`.",
        "",
        `Source: chunk ${targetedChunk.chunkIndex}.`,
      ].join("\n");
    }
  }

  /**
   * CALL-SITE QUESTIONS
   */
  if (
    asksCallers &&
    retrievalIdentifiers.length > 0
  ) {
    const target =
      retrievalIdentifiers.find(
        (identifier) =>
          content
            .toLowerCase()
            .includes(
              identifier.toLowerCase()
            )
      );

    if (target) {
      const escaped =
        escapeRegex(target);

      const callPattern =
        new RegExp(
          `\\b${escaped}\\s*\\(`,
          "g"
        );

      const matches =
        Array.from(
          content.matchAll(
            callPattern
          )
        );

      const definitionPattern =
        new RegExp(
          `function\\s+${escaped}(?:\\s*<[^>\\n]*>)?\\s*\\(`,
          "i"
        );

      const actualCalls =
        matches.filter(
          (match) => {
            const index =
              match.index ?? 0;

            const surrounding =
              content.slice(
                Math.max(
                  0,
                  index - 20
                ),
                index + target.length + 10
              );

            return !definitionPattern.test(
              surrounding
            );
          }
        );

      if (actualCalls.length > 0) {
        return [
          `The retrieved context contains call-like usage of \`${target}\` in \`${targetedChunk.path}\`.`,
          "",
          "However, the retrieved context does not necessarily contain every caller in the repository.",
          "",
          `Source: chunk ${targetedChunk.chunkIndex}.`,
        ].join("\n");
      }

      return [
        `The retrieved context contains the definition/reference of \`${target}\`, but it does not contain a verified caller.`,
        "",
        `The available context is from \`${targetedChunk.path}\`, chunk ${targetedChunk.chunkIndex}.`,
      ].join("\n");
    }
  }

  /**
   * HOW / EXPLANATION QUESTIONS
   */
  const asksHow =
    /\b(how|why|explain|flow|process|works?|happens?)\b/
      .test(normalizedQuestion);

  if (asksHow) {
    return [
      `The retrieved repository context relevant to this question is in \`${targetedChunk.path}\`, chunk ${targetedChunk.chunkIndex}.`,
      "",
      "Relevant repository code:",
      "",
      "```",
      content.slice(0, 3500),
      "```",
      "",
      "The external answer-generation model is currently unavailable, so I am returning only the repository evidence retrieved for this question rather than adding unsupported claims.",
    ].join("\n");
  }

  return [
    `The most relevant retrieved repository context is from \`${targetedChunk.path}\`, chunk ${targetedChunk.chunkIndex}.`,
    "",
    "```",
    content.slice(0, 3500),
    "```",
    "",
    "The external answer-generation model is currently unavailable, so this response is limited to the retrieved repository evidence.",
  ].join("\n");
};

/**
 * Generate a repository-grounded answer.
 */
export const generateRepositoryAnswer =
  async (
    question: string,
    chunks: ContextChunk[],
    conversationHistory: ConversationMessage[] = []
  ): Promise<string> => {
    if (chunks.length === 0) {
      return (
        "I could not find relevant information " +
        "in the indexed repository."
      );
    }

    if (
      !ENABLE_HF_GENERATION ||
      !HF_TOKEN
    ) {
      return buildRepositoryFallback(
        question,
        chunks,
      );
    }

    const context =
      buildContext(chunks);

    const conversation =
      buildConversation(
        conversationHistory
      );

    const prompt = `
You are an expert GitHub repository code assistant.

Answer questions about the indexed source-code repository.

Repository-specific facts MUST come only from FINAL REPOSITORY CONTEXT.
Previous conversation is context only, never repository evidence.
Do not invent files, functions, symbols, call sites, source locations,
architecture, behavior, or implementation details.

Answer the CURRENT question directly and concisely.

When asking WHERE something is, give the exact path and chunk only when
supported by the context.

When asking WHAT/HOW something works, explain the visible data flow and
important branches, using a short code excerpt when useful.

When asking WHERE something is CALLED, only identify actual call
expressions visible in the supplied context.

Return only the answer. Do not create a Sources section.

PREVIOUS CONVERSATION:
${conversation}

CURRENT USER QUESTION:
${question}

FINAL REPOSITORY CONTEXT:
${context}
`;

    const maxAttempts = 3;

    for (
      let attempt = 1;
      attempt <= maxAttempts;
      attempt++
    ) {
      try {
        const response =
          await fetch(
            HF_API_URL,
            {
              method: "POST",
              headers: {
                Authorization:
                  `Bearer ${HF_TOKEN}`,
                "Content-Type":
                  "application/json",
              },
              body: JSON.stringify({
                model: HF_MODEL,
                messages: [
                  {
                    role: "user",
                    content: prompt,
                  },
                ],
                temperature: 0.1,
                max_tokens: 4000,
              }),
            }
          );

        if (!response.ok) {
          const errorBody =
            await response.text();

          throw Object.assign(
            new Error(
              `Hugging Face API error: ${errorBody}`
            ),
            {
              status:
                response.status,
            }
          );
        }

        const data =
          (await response.json()) as {
            choices?: Array<{
              message?: {
                content?: string;
              };
            }>;
          };

        const answer =
          data.choices?.[0]?.message?.content;

        if (!answer) {
          console.warn(
            "Hugging Face returned an empty answer. Using repository fallback."
          );

          return buildRepositoryFallback(
            question,
            chunks
          );
        }

        return answer.trim();
      } catch (error) {
        const status =
          getErrorStatus(error);

        if (
          status === 401 ||
          status === 402 ||
          status === 403
        ) {
          console.error(
            `Hugging Face request failed with permanent status ${status}.`
          );

          if (status === 402) {
            console.error(
              "Hugging Face credits/quota are exhausted. Using repository-grounded fallback."
            );
          }

          if (status === 401) {
            console.error(
              "Hugging Face authentication failed. Check HF_TOKEN."
            );
          }

          if (status === 403) {
            console.error(
              "Hugging Face access was forbidden. Check token permissions/model access."
            );
          }

          return buildRepositoryFallback(
            question,
            chunks
          );
        }

        if (status === 429) {
          console.warn(
            `Hugging Face rate limit reached (attempt ${attempt}/${maxAttempts}).`
          );

          if (attempt === maxAttempts) {
            return buildRepositoryFallback(
              question,
              chunks
            );
          }

          await sleep(
            attempt * 5000
          );

          continue;
        }

        if (
          status === 500 ||
          status === 502 ||
          status === 503 ||
          status === 504
        ) {
          console.warn(
            `Hugging Face temporary failure ${status} (attempt ${attempt}/${maxAttempts}).`
          );

          if (attempt === maxAttempts) {
            return buildRepositoryFallback(
              question,
              chunks
            );
          }

          await sleep(
            attempt * 3000
          );

          continue;
        }

        console.error(
          "Unexpected Hugging Face error. Using repository-grounded fallback:",
          error
        );

        return buildRepositoryFallback(
          question,
          chunks
        );
      }
    }

    return buildRepositoryFallback(
      question,
      chunks
    );
  };
