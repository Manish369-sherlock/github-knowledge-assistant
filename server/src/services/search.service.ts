import {generateEmbedding} from "./embedding.service.js";
import {
  getVectors,
  searchVectors,
} from "./vector.service.js";

interface ConversationMessage {
  role: "user" | "assistant";
  content: string;
}

export interface SearchResult {
  id: string;
  repositoryId: string;
  path: string;
  content: string;
  chunkIndex: number;
  embedding: number[];
  score: number;
  isPrimary: boolean;
  sourceScore: number;
}

type VectorDocument = Omit<
  SearchResult,
  "score" | "isPrimary" | "sourceScore"
> & {
  score?: number;
};

type RetrievalIntent =
  | "definition"
  | "call-site"
  | "parameters"
  | "branch"
  | "flow"
  | "general";

const MAX_CONTEXT_CHUNKS = 20;
const NEIGHBOR_PENALTY = 0.01;
const FLOW_NEIGHBOR_DISTANCE = 2;

/**
 * Normalize whitespace without destroying source-code structure.
 */
const normalizeText = (value: string): string =>
  value.replace(/\r\n/g, "\n").trim();

/**
 * Escape text before placing it inside a dynamic RegExp.
 */
const escapeRegex = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Build a dynamic RegExp using String.raw so regex escapes such as
 * \b and \s are preserved correctly.
 */
const regex = (
  pattern: string,
  flags = "i",
): RegExp => new RegExp(pattern, flags);

/**
 * Extract code-like identifiers from natural-language questions.
 *
 * Examples:
 *
 *   "Where is updateReducerImpl defined?"
 *   -> ["updateReducerImpl"]
 *
 *   "What happens to baseQueue?"
 *   -> ["baseQueue"]
 *
 *   "What does useState do?"
 *   -> ["useState"]
 */
const extractIdentifiers = (
  query: string,
): string[] => {
  const matches =
    query.match(
      /[A-Za-z_$][\w$]*/g,
    ) ?? [];

  const stopWords = new Set([
    "what",
    "does",
    "how",
    "where",
    "why",
    "when",
    "which",
    "who",
    "is",
    "are",
    "was",
    "were",
    "do",
    "did",
    "can",
    "could",
    "would",
    "should",
    "will",
    "the",
    "a",
    "an",
    "and",
    "or",
    "to",
    "of",
    "in",
    "on",
    "for",
    "from",
    "with",
    "about",
    "this",
    "that",
    "it",
    "its",
    "happens",
    "happen",
    "next",
    "explain",
    "tell",
    "show",
    "please",
    "function",
    "method",
    "parameter",
    "parameters",
    "argument",
    "arguments",
    "called",
    "call",
    "defined",
    "definition",
    "implementation",
    "implemented",
    "flow",
    "process",
    "processes",
    "update",
    "updates",
  ]);

  return Array.from(
    new Set(
      matches.filter(
        (identifier) => {
          const normalized =
            identifier.toLowerCase();

          if (
            stopWords.has(normalized)
          ) {
            return false;
          }

          const looksLikeCode =
            /[A-Z]/.test(identifier) ||
            identifier.includes("_") ||
            identifier.includes("$");

          return (
            looksLikeCode &&
            identifier.length >= 3
          );
        },
      ),
    ),
  );
};

/**
 * Resolve vague follow-up questions against the
 * recent conversation.
 */
const buildSearchQuery = (
  query: string,
  conversationHistory: ConversationMessage[],
): string => {
  const recentConversation =
    conversationHistory
      .slice(-6)
      .map(
        (message) =>
          `${message.role}: ${message.content}`,
      )
      .join("\n");

  if (!recentConversation) {
    return query;
  }

  const isFollowUp =
    /\b(it|its|this|that|these|those|the function|the method|the hook|the reducer|the parameter|what happens next|what about)\b/i.test(
      query,
    );

  if (!isFollowUp) {
    return query;
  }

  return [
    query,
    "",
    "Previous conversation:",
    recentConversation,
  ].join("\n");
};

/**
 * Detect what kind of evidence the user is asking for.
 */
const detectIntent = (
  query: string,
): RetrievalIntent => {
  const normalized =
    query.toLowerCase();

  if (
    /\bwhere\b.*\b(?:defined|definition|implemented|implementation)\b/i.test(
      normalized,
    ) ||
    /\b(?:definition|implementation)\b/i.test(
      normalized,
    )
  ) {
    return "definition";
  }

  if (
    /\bwhere\b.*\b(?:called|call|used|usage|invoked|invocation)\b/i.test(
      normalized,
    ) ||
    /\b(?:callers?|call sites?|usages?)\b/i.test(
      normalized,
    )
  ) {
    return "call-site";
  }

  if (
    /\b(?:parameters?|arguments?)\b/i.test(
      normalized,
    ) &&
    /\b(?:what|which|does|accept|takes?)\b/i.test(
      normalized,
    )
  ) {
    return "parameters";
  }

  if (
    /\b(?:when|if)\b.*\b(?:null|undefined|empty|false|true)\b/i.test(
      normalized,
    ) ||
    /\bwhat happens\b.*\b(?:null|undefined|empty)\b/i.test(
      normalized,
    )
  ) {
    return "branch";
  }

  if (
    /\b(?:how does|how do|how)\b.*\b(?:work|works|flow|process|processed)\b/i.test(
      normalized,
    ) ||
    /\b(?:explain|describe)\b.*\b(?:flow|process|execution)\b/i.test(
      normalized,
    ) ||
    /\bupdate flow\b/i.test(
      normalized,
    )
  ) {
    return "flow";
  }

  return "general";
};

/**
 * Extract identifiers involved in a concrete branch condition.
 */
const extractConditionIdentifiers = (
  query: string,
): string[] => {
  const conditionMatch =
    query.match(
      /\b(?:when|if)\s+(.+?)(?:\?|$)/i,
    );

  if (!conditionMatch) {
    return [];
  }

  return extractIdentifiers(
    conditionMatch[1],
  );
};

/**
 * Check whether a chunk contains a genuine function
 * or variable declaration for the requested identifier.
 *
 * String.raw is important here. Without it, \b and \s
 * inside a template literal can be interpreted before
 * they reach RegExp.
 */
const containsDefinition = (
  content: string,
  identifier: string,
): boolean => {
  const escaped =
    escapeRegex(identifier);

  const patterns = [
    regex(
      String.raw`\bfunction\s+${escaped}(?:\s*<[^>\n]*>)?\s*\(`,
      "i",
    ),

    regex(
      String.raw`\b(?:const|let|var)\s+${escaped}\s*=\s*(?:async\s+)?(?:function\s*)?\(`,
      "i",
    ),

    regex(
      String.raw`\b(?:const|let|var)\s+${escaped}\s*=\s*(?:async\s+)?function\b`,
      "i",
    ),

    regex(
      String.raw`\bexport\s+(?:default\s+)?(?:async\s+)?function\s+${escaped}\b`,
      "i",
    ),

    regex(
      String.raw`\bexport\s+(?:const|let|var)\s+${escaped}\s*=`,
      "i",
    ),

    regex(
      String.raw`(?:^|[\n,{;])\s*(?:async\s+)?${escaped}\s*\(`,
      "i",
    ),

    regex(
      String.raw`\b${escaped}\s*=\s*(?:async\s*)?\([^)]*\)\s*=>`,
      "is",
    ),

    regex(
      String.raw`\b${escaped}\s*=\s*(?:async\s+)?[A-Za-z_$][\w$]*\s*=>`,
      "i",
    ),
  ];

  return patterns.some(
    (pattern) =>
      pattern.test(content),
  );
};

/**
 * Check whether a chunk contains a genuine call
 * to the requested identifier.
 */
const containsCallSite = (
  content: string,
  identifier: string,
): boolean => {
  const escaped =
    escapeRegex(identifier);

  const callPattern =
    regex(
      String.raw`\b${escaped}\s*\(`,
      "g",
    );

  const matches =
    Array.from(
      content.matchAll(
        callPattern,
      ),
    );

  if (matches.length === 0) {
    return false;
  }

  const functionDefinitionPattern =
    regex(
      String.raw`\bfunction\s+${escaped}\s*\(`,
      "i",
    );

  const variableDefinitionPattern =
    regex(
      String.raw`\b(?:const|let|var)\s+${escaped}\s*=`,
      "i",
    );

  for (const match of matches) {
    const index =
      match.index ?? 0;

    const surrounding =
      content.slice(
        Math.max(0, index - 60),
        Math.min(
          content.length,
          index + identifier.length + 20,
        ),
      );

    if (
      functionDefinitionPattern.test(
        surrounding,
      ) ||
      variableDefinitionPattern.test(
        surrounding,
      )
    ) {
      continue;
    }

    return true;
  }

  return false;
};

/**
 * Check whether a chunk contains the requested
 * parameter/declaration information.
 */
const containsParameterEvidence = (
  content: string,
  identifier: string,
): boolean => {
  const escaped =
    escapeRegex(identifier);

  const patterns = [
    regex(
      String.raw`\bfunction\s+${escaped}(?:\s*<[^>\n]*>)?\s*\([^)]*\)`,
      "is",
    ),

    regex(
      String.raw`\b${escaped}\s*=\s*(?:async\s*)?\([^)]*\)\s*=>`,
      "is",
    ),

    regex(
      String.raw`\b${escaped}\s*\([^)]*\)`,
      "is",
    ),
  ];

  return patterns.some(
    (pattern) =>
      pattern.test(content),
  );
};

/**
 * Detect an exact branch such as:
 *
 *   if (baseQueue === null)
 *
 * or:
 *
 *   if (queue === null)
 */
const containsBranchEvidence = (
  content: string,
  identifiers: string[],
): boolean => {
  if (
    identifiers.length === 0
  ) {
    return false;
  }

  return identifiers.some(
    (identifier) => {
      const escaped =
        escapeRegex(identifier);

      const patterns = [
        regex(
          String.raw`\bif\s*\(\s*${escaped}\s*===\s*null\s*\)`,
        ),

        regex(
          String.raw`\bif\s*\(\s*${escaped}\s*!==\s*null\s*\)`,
        ),

        regex(
          String.raw`\bif\s*\(\s*${escaped}\s*==\s*null\s*\)`,
        ),

        regex(
          String.raw`\bif\s*\(\s*${escaped}\s*!=\s*null\s*\)`,
        ),

        regex(
          String.raw`\b${escaped}\s*===\s*null\b`,
        ),

        regex(
          String.raw`\b${escaped}\s*!==\s*null\b`,
        ),

        regex(
          String.raw`\b${escaped}\s*==\s*null\b`,
        ),

        regex(
          String.raw`\b${escaped}\s*!=\s*null\b`,
        ),
      ];

      return patterns.some(
        (pattern) =>
          pattern.test(content),
      );
    },
  );
};

/**
 * Detect whether the chunk contains an exact identifier
 * as a source-code token rather than merely a substring.
 */
const containsIdentifier = (
  content: string,
  identifier: string,
): boolean => {
  const escaped =
    escapeRegex(identifier);

  return regex(
    String.raw`\b${escaped}\b`,
    "i",
  ).test(content);
};

/**
 * Check whether the chunk appears to contain
 * implementation/body logic for an identifier.
 */
const containsImplementationEvidence = (
  content: string,
  identifier: string,
): boolean => {
  if (
    !containsDefinition(
      content,
      identifier,
    )
  ) {
    return false;
  }

  const normalized =
    content.toLowerCase();

  return (
    normalized.includes("return ") ||
    normalized.includes("if (") ||
    normalized.includes("if(") ||
    normalized.includes("switch (") ||
    normalized.includes("switch(") ||
    normalized.includes("while (") ||
    normalized.includes("for (") ||
    normalized.includes("for(") ||
    normalized.includes("const ") ||
    normalized.includes("let ") ||
    normalized.includes("var ")
  );
};

/**
 * Apply deterministic query-aware scoring.
 *
 * Semantic similarity remains the base signal.
 * Exact source evidence is then used to rerank.
 */
const getIntentAdjustment = (
  path: string,
  content: string,
  query: string,
  intent: RetrievalIntent,
  identifiers: string[],
): number => {
  const normalizedPath =
    path.toLowerCase();

  const normalizedContent =
    content.toLowerCase();

  let adjustment = 0;

  /**
   * --------------------------------------------------
   * 1. Exact identifier presence
   * --------------------------------------------------
   */
  for (
    const identifier of identifiers
  ) {
    const token =
      identifier.toLowerCase();

    if (
      containsIdentifier(
        content,
        identifier,
      )
    ) {
      adjustment += 0.12;
    }

    if (
      normalizedPath.includes(
        token,
      )
    ) {
      adjustment += 0.08;
    }
  }

  /**
   * --------------------------------------------------
   * 2. Intent-specific retrieval
   * --------------------------------------------------
   */
  if (
    intent === "definition"
  ) {
    for (
      const identifier of identifiers
    ) {
      if (
        containsDefinition(
          content,
          identifier,
        )
      ) {
        adjustment += 0.80;
      }
    }
  }

  if (
    intent === "call-site"
  ) {
    for (
      const identifier of identifiers
    ) {
      if (
        containsCallSite(
          content,
          identifier,
        )
      ) {
        adjustment += 0.60;
      }
    }

    const hasDefinition =
      identifiers.some(
        (identifier) =>
          containsDefinition(
            content,
            identifier,
          ),
      );

    if (hasDefinition) {
      adjustment -= 0.30;
    }
  }

  if (
    intent === "parameters"
  ) {
    for (
      const identifier of identifiers
    ) {
      if (
        containsParameterEvidence(
          content,
          identifier,
        )
      ) {
        adjustment += 0.65;
      }
    }
  }

  if (
    intent === "branch"
  ) {
    const conditionIdentifiers =
      extractConditionIdentifiers(
        query,
      );

    const targets =
      conditionIdentifiers.length > 0
        ? conditionIdentifiers
        : identifiers;

    if (
      containsBranchEvidence(
        content,
        targets,
      )
    ) {
      adjustment += 0.85;
    }
  }

  if (
    intent === "flow"
  ) {
    /**
     * Flow questions should strongly prefer the actual
     * implementation rather than a later call/reference.
     */
    const isCodeFile =
      /\.(?:[cm]?[jt]sx?|flow|py|java|go|cpp|c|cs|rb|php|rs|swift|kt|kts)$/i.test(
        normalizedPath,
      );

    if (isCodeFile) {
      adjustment += 0.08;
    }

    for (
      const identifier of identifiers
    ) {
      if (
        containsDefinition(
          content,
          identifier,
        )
      ) {
        adjustment += 0.75;
      }

      if (
        containsImplementationEvidence(
          content,
          identifier,
        )
      ) {
        adjustment += 0.25;
      }
    }

    if (
      normalizedContent.includes(
        "return ",
      )
    ) {
      adjustment += 0.03;
    }
  }

  /**
   * --------------------------------------------------
   * 3. React-specific implementation signals
   * --------------------------------------------------
   */
  if (
    /\b(?:hook|hooks)\b/i.test(
      query,
    )
  ) {
    if (
      normalizedPath.includes(
        "reactfiberhooks",
      )
    ) {
      adjustment += 0.16;
    }

    if (
      normalizedPath.includes(
        "react-reconciler",
      )
    ) {
      adjustment += 0.06;
    }

    if (
      normalizedPath.includes(
        "react-mcp-server",
      )
    ) {
      adjustment -= 0.15;
    }
  }

  if (
    /\bstate\b|\busestate\b/i.test(
      query,
    )
  ) {
    if (
      normalizedPath.includes(
        "reactfiberhooks",
      )
    ) {
      adjustment += 0.12;
    }

    if (
      normalizedContent.includes(
        "basicstatereducer",
      )
    ) {
      adjustment += 0.06;
    }

    if (
      normalizedContent.includes(
        "mountstate",
      )
    ) {
      adjustment += 0.06;
    }

    if (
      normalizedContent.includes(
        "updatestate",
      )
    ) {
      adjustment += 0.06;
    }
  }

  if (
    /\beffect\b|\buseeffect\b/i.test(
      query,
    )
  ) {
    if (
      normalizedPath.includes(
        "reactfiberhooks",
      )
    ) {
      adjustment += 0.12;
    }

    if (
      normalizedContent.includes(
        "mounteffect",
      )
    ) {
      adjustment += 0.12;
    }

    if (
      normalizedContent.includes(
        "updateeffect",
      )
    ) {
      adjustment += 0.08;
    }
  }

  if (
    /\bfiber\b/i.test(
      query,
    ) &&
    normalizedPath.includes(
      "reactfiber",
    )
  ) {
    adjustment += 0.08;
  }

  /**
   * --------------------------------------------------
   * 4. Low-value retrieval areas
   * --------------------------------------------------
   */
  const lowValueAreas = [
    "react-mcp-server",
    "devtools-shell",
    "/fixtures/",
    "/examples/",
    "/tests/",
    "__tests__",
    "/mocks/",
  ];

  for (
    const area of lowValueAreas
  ) {
    if (
      normalizedPath.includes(
        area,
      )
    ) {
      adjustment -= 0.08;
    }
  }

  return adjustment;
};

/**
 * Determine whether a chunk contains strong
 * exact evidence for the current intent.
 */
const getEvidenceBoost = (
  path: string,
  content: string,
  query: string,
  intent: RetrievalIntent,
  identifiers: string[],
): number => {
  let boost = 0;

  if (
    intent === "definition"
  ) {
    if (
      identifiers.some(
        (identifier) =>
          containsDefinition(
            content,
            identifier,
          ),
      )
    ) {
      boost += 0.40;
    }
  }

  if (
    intent === "call-site"
  ) {
    if (
      identifiers.some(
        (identifier) =>
          containsCallSite(
            content,
            identifier,
          ),
      )
    ) {
      boost += 0.30;
    }
  }

  if (
    intent === "parameters"
  ) {
    if (
      identifiers.some(
        (identifier) =>
          containsParameterEvidence(
            content,
            identifier,
          ),
      )
    ) {
      boost += 0.25;
    }
  }

  if (
    intent === "branch"
  ) {
    const conditionIdentifiers =
      extractConditionIdentifiers(
        query,
      );

    const targets =
      conditionIdentifiers.length > 0
        ? conditionIdentifiers
        : identifiers;

    if (
      containsBranchEvidence(
        content,
        targets,
      )
    ) {
      boost += 0.40;
    }
  }

  if (
    intent === "flow"
  ) {
    /**
     * Actual definition is the strongest evidence for
     * "how does X work?"
     */
    if (
      identifiers.some(
        (identifier) =>
          containsDefinition(
            content,
            identifier,
          ),
      )
    ) {
      boost += 0.45;
    }

    /**
     * Additional boost for implementation logic.
     */
    if (
      identifiers.some(
        (identifier) =>
          containsImplementationEvidence(
            content,
            identifier,
          ),
      )
    ) {
      boost += 0.20;
    }
  }

  void path;

  return boost;
};

/**
 * Determine whether the query contains a concrete
 * source identifier that should receive exact matching.
 */
const hasConcreteIdentifiers = (
  identifiers: string[],
): boolean =>
  identifiers.length > 0;

/**
 * Search repository code.
 *
 * Retrieval pipeline:
 *
 *   1. Resolve follow-up context
 *   2. Generate embedding
 *   3. Semantic vector retrieval
 *   4. Load complete repository vector index
 *   5. Apply deterministic code-aware reranking
 *   6. Recover exact source evidence
 *   7. Rank strong primary evidence
 *   8. Expand strong results with neighbors
 *   9. Rank final evidence
 *  10. Return bounded context
 */
export const searchRepository = async (
  repositoryId: string,
  query: string,
  limit = 5,
  conversationHistory: ConversationMessage[] = [],
): Promise<SearchResult[]> => {
  /**
   * --------------------------------------------------
   * 1. Normalize limit
   * --------------------------------------------------
   */
  const resultLimit = Math.max(
    1,
    Math.min(
      Number(limit) || 5,
      20,
    ),
  );

  /**
   * --------------------------------------------------
   * 2. Resolve follow-up context
   * --------------------------------------------------
   */
  const searchQuery =
    buildSearchQuery(
      query,
      conversationHistory,
    );

  const intent =
    detectIntent(searchQuery);

  const identifiers =
    extractIdentifiers(
      searchQuery,
    );

  /**
   * --------------------------------------------------
   * 3. Generate query embedding
   * --------------------------------------------------
   */
  const queryEmbedding =
    await generateEmbedding(
      searchQuery,
    );

  /**
   * --------------------------------------------------
   * 4. Semantic vector search
   * --------------------------------------------------
   */
  const candidateLimit = Math.min(
    Math.max(
      resultLimit * 4,
      20,
    ),
    50,
  );

  const primaryResults =
    await searchVectors(
      repositoryId,
      queryEmbedding,
      candidateLimit,
      searchQuery,
    );

  /**
   * --------------------------------------------------
   * 5. Load repository vectors
   * --------------------------------------------------
   */
  const allVectors =
    await getVectors(
      repositoryId,
    );

  if (
    allVectors.length === 0
  ) {
    return [];
  }

  interface RankedCandidate
    extends VectorDocument {
    score: number;
    sourceScore: number;
    isPrimary: boolean;
  }

  const candidates =
    new Map<
      string,
      RankedCandidate
    >();

  /**
   * --------------------------------------------------
   * 6. Start with semantic results
   * --------------------------------------------------
   */
  for (
    const result of primaryResults
  ) {
    const intentAdjustment =
      getIntentAdjustment(
        result.path,
        result.content,
        searchQuery,
        intent,
        identifiers,
      );

    const evidenceBoost =
      getEvidenceBoost(
        result.path,
        result.content,
        searchQuery,
        intent,
        identifiers,
      );

    const adjustedScore =
      result.score +
      intentAdjustment +
      evidenceBoost;

    candidates.set(
      result.id,
      {
        ...result,
        score: adjustedScore,
        sourceScore: result.score,
        isPrimary: true,
      },
    );
  }

  /**
   * --------------------------------------------------
   * 7. Exact evidence recovery
   * --------------------------------------------------
   *
   * Semantic search is useful for recall, but exact
   * source evidence must win when a concrete symbol
   * is present.
   */
  const exactEvidence =
    hasConcreteIdentifiers(
      identifiers,
    )
      ? allVectors
          .map((document) => {
            const intentAdjustment =
              getIntentAdjustment(
                document.path,
                document.content,
                searchQuery,
                intent,
                identifiers,
              );

            const evidenceBoost =
              getEvidenceBoost(
                document.path,
                document.content,
                searchQuery,
                intent,
                identifiers,
              );

            return {
              ...document,
              score:
                intentAdjustment +
                evidenceBoost,
              sourceScore: 0,
              isPrimary: true,
            };
          })
          .filter(
            (document) =>
              document.score > 0,
          )
          .sort(
            (a, b) => {
              if (
                b.score !==
                a.score
              ) {
                return (
                  b.score -
                  a.score
                );
              }

              if (
                a.path !==
                b.path
              ) {
                return a.path.localeCompare(
                  b.path,
                );
              }

              return (
                a.chunkIndex -
                b.chunkIndex
              );
            },
          )
          .slice(
            0,
            Math.min(
              resultLimit * 4,
              20,
            ),
          )
      : [];

  /**
   * Exact evidence always competes with semantic
   * candidates. If the exact implementation is found,
   * it must not be replaced by a semantically similar
   * later reference.
   */
  for (
    const evidence of exactEvidence
  ) {
    const existing =
      candidates.get(
        evidence.id,
      );

    const existingScore =
      existing?.score ?? 0;

    if (
      !existing ||
      evidence.score >
        existingScore
    ) {
      candidates.set(
        evidence.id,
        {
          ...evidence,
          score:
            Math.max(
              evidence.score,
              existingScore,
            ),
          sourceScore:
            existing?.sourceScore ??
            0,
          isPrimary: true,
        },
      );
    }
  }

  /**
   * --------------------------------------------------
   * 8. Rank primary candidates
   * --------------------------------------------------
   */
  const rankedCandidates =
    Array.from(
      candidates.values(),
    )
      .sort(
        (a, b) => {
          /**
           * Primary evidence must first be ordered
           * by adjusted retrieval score.
           */
          if (
            b.score !==
            a.score
          ) {
            return (
              b.score -
              a.score
            );
          }

          /**
           * Prefer actual primary retrieval results
           * over synthesized exact evidence on ties.
           */
          if (
            a.isPrimary !==
            b.isPrimary
          ) {
            return a.isPrimary
              ? -1
              : 1;
          }

          if (
            a.path !==
            b.path
          ) {
            return a.path.localeCompare(
              b.path,
            );
          }

          return (
            a.chunkIndex -
            b.chunkIndex
          );
        },
      );

  /**
   * A concrete flow question needs a contiguous implementation window, not a
   * mixture of the function definition and later call sites. The definition
   * anchors that window; adjacent chunks contain the body when a function
   * crosses a chunk boundary.
   */
  const flowDefinitions =
    intent === "flow"
      ? rankedCandidates.filter(
          (candidate) =>
            identifiers.some(
              (identifier) =>
                containsDefinition(
                  candidate.content,
                  identifier,
                ),
            ),
        )
      : [];

  const rankedPrimary =
    flowDefinitions.length > 0
      ? flowDefinitions.slice(0, 1)
      : rankedCandidates.slice(
          0,
          Math.min(
            resultLimit * 2,
            20,
          ),
        );

  if (
    rankedPrimary.length === 0
  ) {
    return [];
  }

  /**
   * --------------------------------------------------
   * 9. Expand with adjacent chunks
   * --------------------------------------------------
   *
   * Strong implementation chunks receive their
   * immediately previous and next chunks.
   */
  const expandedResults =
    new Map<
      string,
      SearchResult
    >();

  const addResult = (
    result: SearchResult,
  ) => {
    const existing =
      expandedResults.get(
        result.id,
      );

    if (
      !existing ||
      result.score >
        existing.score
    ) {
      expandedResults.set(
        result.id,
        result,
      );
    }
  };

  for (
    const primary of rankedPrimary
  ) {
    addResult({
      ...primary,
      score:
        primary.score,
      isPrimary: true,
      sourceScore:
        primary.sourceScore ||
        primary.score,
    });

    const neighborDistance =
      intent === "flow" &&
      flowDefinitions.length > 0
        ? FLOW_NEIGHBOR_DISTANCE
        : 1;

    for (
      let distance = 1;
      distance <= neighborDistance;
      distance++
    ) {
      for (
        const neighborIndex of [
          primary.chunkIndex - distance,
          primary.chunkIndex + distance,
        ]
      ) {
        const neighbor =
          allVectors.find(
            (document) =>
              document.path ===
                primary.path &&
              document.chunkIndex ===
                neighborIndex,
          );

        if (neighbor) {
          addResult({
            ...neighbor,
            score:
              primary.score -
              NEIGHBOR_PENALTY *
                distance,
            isPrimary: false,
            sourceScore:
              primary.sourceScore ||
              primary.score,
          });
        }
      }
    }
  }

  /**
   * --------------------------------------------------
   * 10. Final ranking
   * --------------------------------------------------
   */
  const rankedResults =
    Array.from(
      expandedResults.values(),
    ).sort(
      (a, b) => {
        if (
          b.score !==
          a.score
        ) {
          return (
            b.score -
            a.score
          );
        }

        /**
         * Prefer primary evidence on ties.
         */
        if (
          a.isPrimary !==
          b.isPrimary
        ) {
          return a.isPrimary
            ? -1
            : 1;
        }

        if (
          a.path !==
          b.path
        ) {
          return a.path.localeCompare(
            b.path,
          );
        }

        return (
          a.chunkIndex -
          b.chunkIndex
        );
      },
    );

  /**
   * --------------------------------------------------
   * 11. Bound final context
   * --------------------------------------------------
   */
  const finalResults =
    rankedResults.slice(
      0,
      Math.min(
        resultLimit * 3,
        MAX_CONTEXT_CHUNKS,
      ),
    );

  /**
   * --------------------------------------------------
   * 12. Deterministic source-code ordering
   * --------------------------------------------------
   *
   * Retrieval selection is already complete.
   * This only controls presentation order.
   */
  finalResults.sort(
    (a, b) => {
      if (
        a.path !==
        b.path
      ) {
        return a.path.localeCompare(
          b.path,
        );
      }

      return (
        a.chunkIndex -
        b.chunkIndex
      );
    },
  );

  return finalResults;
};
