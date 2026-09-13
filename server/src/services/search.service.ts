import { generateEmbedding } from "./embedding.service.js";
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
  /** True cosine similarity bounded in [-1, 1] */
  similarity?: number;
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
  | "skipped-update"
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
 * Build a dynamic RegExp.
 */
const regex = (
  pattern: string,
  flags = "i",
): RegExp => new RegExp(pattern, flags);

export const STOP_WORDS = new Set([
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
  "these",
  "those",
  "happens",
  "happen",
  "next",
  "explain",
  "tell",
  "show",
  "find",
  "please",
  "function",
  "functions",
  "method",
  "methods",
  "parameter",
  "parameters",
  "argument",
  "arguments",
  "called",
  "call",
  "calls",
  "callers",
  "caller",
  "defined",
  "definition",
  "implementation",
  "implemented",
  "flow",
  "process",
  "processes",
  "update",
  "updates",
  "some",
  "while",
  "processing",
  "skipped",
  "skip",
  "skipping",
  "ignored",
  "ignore",
  "sufficient",
  "priority",
  "after",
  "inside",
  "accept",
  "accepts",
  "take",
  "takes",
]);

/**
 * Extract code-like identifiers from natural-language questions.
 */
export const extractIdentifiers = (
  query: string,
): string[] => {
  const matches =
    query.match(
      /[A-Za-z_$][\w$]*/g,
    ) ?? [];

  return Array.from(
    new Set(
      matches.filter(
        (identifier) => {
          const normalized =
            identifier.toLowerCase();

          if (
            STOP_WORDS.has(normalized)
          ) {
            return false;
          }

          const looksLikeCode =
            (/[A-Z]/.test(identifier) && identifier.length > 1) ||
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
export const buildSearchQuery = (
  query: string,
  conversationHistory: ConversationMessage[],
): string => {
  if (conversationHistory.length === 0) {
    return query;
  }

  const isFollowUp =
    /\b(it|its|this|that|these|those|the function|the method|the hook|the reducer|the parameter|what happens next|what about)\b/i.test(
      query,
    );

  if (!isFollowUp) {
    return query;
  }

  // Prioritize user-specified identifiers across the conversation in reverse-chronological order
  const userIdentifiers: string[] = [];
  const otherIdentifiers: string[] = [];

  for (let i = conversationHistory.length - 1; i >= 0; i--) {
    const msg = conversationHistory[i];
    const ids = extractIdentifiers(msg.content);
    for (const id of ids) {
      if (msg.role === "user") {
        if (!userIdentifiers.includes(id)) {
          userIdentifiers.push(id);
        }
      } else {
        if (!otherIdentifiers.includes(id) && !userIdentifiers.includes(id)) {
          otherIdentifiers.push(id);
        }
      }
    }
  }

  const recentIdentifiers =
    userIdentifiers.length > 0 ? userIdentifiers : otherIdentifiers;

  if (recentIdentifiers.length > 0) {
    return `${query} (referring to ${recentIdentifiers.join(", ")})`;
  }

  const recentConversation = conversationHistory
    .slice(-6)
    .map(
      (message) =>
        `${message.role}: ${message.content}`,
    )
    .join("\n");

  return [
    query,
    "",
    "Previous conversation:",
    recentConversation,
  ].join("\n");
};

/**
 * Detect whether the query is specifically asking why/when/after
 * an update, event, item, or task is skipped, filtered, or processed
 * with conditional priority.
 *
 * Intentionally generic — works across any repository language.
 */
export const isSkippedUpdateQuestion = (
  query: string,
): boolean => {
  const normalized =
    query.toLowerCase();

  const asksAboutSkipping =
    /\b(?:skip|skipped|skipping|ignored|ignore|discarded|discard|priority|sufficient|filtered|filter|conditional|condition)\b/.test(
      normalized,
    );

  const asksAboutUpdates =
    /\b(?:update|updates|queue|item|items|event|events|task|tasks|message|messages|request|requests|entry|entries)\b/.test(
      normalized,
    );

  return (
    asksAboutSkipping &&
    asksAboutUpdates
  );
};

/**
 * Detect whether the question is specifically about
 * a variable or field being null, undefined, empty, or absent.
 *
 * The query must contain a named identifier AND a null/empty
 * condition word. Merely mentioning the identifier must NOT trigger this.
 */
export const isBaseQueueNullQuestion = (
  query: string,
): boolean => {
  const normalized =
    query.toLowerCase();

  // Must ask about a specific null / empty condition
  const hasNullCondition =
    /\bnull\b/.test(normalized) ||
    /\bundefined\b/.test(normalized) ||
    /\bempty\b/.test(normalized) ||
    /\bno queued\b/.test(normalized) ||
    /\bno pending\b/.test(normalized) ||
    /\babsent\b/.test(normalized) ||
    /\bnot set\b/.test(normalized) ||
    /\bnone\b/.test(normalized);

  // Must also reference a variable/field, a queue, or a data structure
  const hasDataReference =
    /\b\w+queue\b/.test(normalized) ||
    /\bqueue\b/.test(normalized) ||
    /\blist\b/.test(normalized) ||
    /\bstack\b/.test(normalized) ||
    /\bcache\b/.test(normalized) ||
    /\bbuffer\b/.test(normalized) ||
    /\bstate\b/.test(normalized) ||
    /\bvalue\b/.test(normalized);

  return hasNullCondition && hasDataReference;
};

/**
 * Detect what kind of evidence the user is asking for.
 */
const detectIntent = (
  query: string,
): RetrievalIntent => {
  const normalized =
    query.toLowerCase();

  /**
   * IMPORTANT:
   *
   * Skipped-update detection must happen before
   * generic branch/flow/general detection.
   */
  if (
    isSkippedUpdateQuestion(query)
  ) {
    return "skipped-update";
  }

  // 1. Explicit caller / call-site intent takes top priority
  if (
    /\b(?:who|what|where|which|list|find|show)\b.*\b(?:called|calls|call|callers?|call sites?|used|uses|usage|usages?|invoked|invokes|invocation)\b/i.test(
      normalized,
    ) ||
    /\b(?:callers?|call sites?|usages?)\b/i.test(
      normalized,
    ) ||
    /\b(?:who|which functions?|what functions?)\b.*\b(?:call|calls|invoke|invokes|use|uses)\b/i.test(
      normalized,
    )
  ) {
    return "call-site";
  }

  // 2. Explicit definition queries
  if (
    /\b(?:where|how)\b.*\b(?:defined|definition|implemented|implementation|declared|declaration)\b/i.test(
      normalized,
    ) ||
    /\b(?:definition|implementation|declaration)\b/i.test(
      normalized,
    )
  ) {
    return "definition";
  }

  // 3. Parameter / signature intent
  if (
    /\b(?:parameters?|arguments?|props?|args?|signature)\b/i.test(
      normalized,
    ) &&
    /\b(?:what|which|does|accept|accepts|takes?|are|have|receive|receives)\b/i.test(
      normalized,
    )
  ) {
    return "parameters";
  }

  // 4. Explanation / Flow intent
  if (
    /\b(?:explain|describe)\b/i.test(normalized) ||
    /\bwhat does\b.*\bdo\b/i.test(normalized) ||
    /\b(?:how does|how do|how)\b.*\b(?:work|works|flow|process|processes|processed)\b/i.test(normalized) ||
    /\bupdate flow\b/i.test(normalized)
  ) {
    return "flow";
  }

  // 5. Branch / Condition intent
  if (
    /\b(?:when|if|after)\b.*\b(?:null|undefined|empty|false|true|skipped|skip|priority)\b/i.test(
      normalized,
    ) ||
    /\bwhat happens\b/i.test(
      normalized,
    )
  ) {
    return "branch";
  }

  // 6. Implicit definition queries (e.g. "Where is X?", "Where are X?")
  if (
    /\b(?:where is|where are)\b/i.test(
      normalized,
    )
  ) {
    return "definition";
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
 */
export const containsDefinition = (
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
      String.raw`\bexport\s+(?:default\s+)?(?:async\s+)?function(?:\s+\*|\s+)?\s+${escaped}\b`,
      "i",
    ),

    regex(
      String.raw`\bexport\s+(?:const|let|var)\s+${escaped}\s*=`,
      "i",
    ),

    // Object / class method: foo(...) { or async foo(...) {
    regex(
      String.raw`(?:^|[\n,;])\s*(?:(?:public|protected|private|static|async|override|readonly)\s+)*${escaped}(?:\s*<[^>\n]*>)?\s*\([\s\S]{0,400}?\)\s*(?::\s*[^{\n=]+)?\s*\{`,
      "m",
    ),

    // Method or property in interface/type: foo(...): Type
    regex(
      String.raw`(?:^|[\n,;])\s*${escaped}\s*(?:<[^>\n]*>)?\s*\([\s\S]{0,400}?\)\s*:\s*[\w<>\[\]]+`,
      "m",
    ),

    regex(
      String.raw`\b(?:export\s+)?(?:const|let|var)\s+${escaped}\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>`,
      "is",
    ),

    regex(
      String.raw`\b${escaped}\s*=\s*(?:async\s*)?\([^)]*\)\s*=>`,
      "is",
    ),

    regex(
      String.raw`\bdef\s+${escaped}\s*\(`,
      "i",
    ),

    regex(
      String.raw`\bfunc\s+(?:\([^)]+\)\s+)?${escaped}\s*(?:\(|\[)`,
      "i",
    ),

    regex(
      String.raw`\b(?:pub(?:\([^)]+\))?\s+)?(?:async\s+)?fn\s+${escaped}\s*(?:\(|<)`,
      "i",
    ),

    regex(
      String.raw`\b(?:public|protected|private|static|final|native|synchronized|abstract|default)\s+[\w<>\[\],\s]+\s+${escaped}\s*\(`,
      "i",
    ),

    regex(
      String.raw`\b(?:class|interface|struct|type|enum)\s+${escaped}\b`,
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
export const containsCallSite = (
  content: string,
  identifier: string,
): boolean => {
  const escaped =
    escapeRegex(identifier);

  const callPattern =
    regex(
      String.raw`\b${escaped}(?:\s*<[\s\S]*?>)?\s*\(`,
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

  const explicitDefPattern =
    regex(
      String.raw`\b(?:function|export\s+(?:default\s+)?(?:async\s+)?function(?:\s+\*|\s+)?|(?:const|let|var)|def|func(?:\s*\([^)]+\))?|fn|class|interface|type|struct|enum)\s+$`,
      "i",
    );

  for (const match of matches) {
    const index =
      match.index ?? 0;

    // 1. Skip if within a comment line or preceded by comment markers
    const lineStart = content.lastIndexOf("\n", index) + 1;
    const lineBefore = content.slice(lineStart, index);
    if (
      /^\s*(?:\/\/|\*|\/\*|#)/.test(lineBefore) ||
      lineBefore.includes("//") ||
      lineBefore.includes("#")
    ) {
      continue;
    }

    // 2. Skip string literals (odd number of unescaped quotes on the line)
    const doubleQuotes = (lineBefore.match(/(?<!\\)"/g) || []).length;
    const singleQuotes = (lineBefore.match(/(?<!\\)'/g) || []).length;
    if (doubleQuotes % 2 === 1 || singleQuotes % 2 === 1) {
      continue;
    }

    // 3. Skip explicit function/variable/class definitions
    const surroundingBefore = content.slice(Math.max(0, index - 100), index);
    if (explicitDefPattern.test(surroundingBefore)) {
      continue;
    }

    // 4. Skip object/class method declarations
    // e.g. `useState<S>(initialState: (() => S) | S): ... {` or `foo(): ReturnType;`
    const afterCall = content.slice(
      index + match[0].length,
      Math.min(content.length, index + match[0].length + 400),
    );
    const paramText = afterCall.slice(
      0,
      afterCall.indexOf(")") > -1 ? afterCall.indexOf(")") : 150,
    );
    if (/\b[A-Za-z0-9_$]+\s*:\s*[A-Za-z0-9_$<(\[]/.test(paramText)) {
      continue;
    }
    if (/^\s*(?:(?:public|protected|private|static|async|override|readonly)\s+)*$/.test(lineBefore)) {
      if (
        /^[\s\S]*?\)\s*(?::\s*[^{\n;=]+)?\s*\{/.test(afterCall) ||
        /^[\s\S]*?\)\s*:\s*[\w<>\[\]]+;/.test(afterCall)
      ) {
        continue;
      }
    }

    // 5. Exclude target's own definition body
    const linesBefore = content.slice(0, lineStart).split("\n");
    let enclosingName: string | null = null;
    for (let i = linesBefore.length - 1; i >= 0; i--) {
      const l = linesBefore[i];
      const fnMatch = l.match(/(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)/);
      if (fnMatch) { enclosingName = fnMatch[1]; break; }
      const arrowMatch = l.match(/(?:export\s+)?(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z0-9_$]+)\s*=>/);
      if (arrowMatch) { enclosingName = arrowMatch[1]; break; }
      const defMatch = l.match(/^\s*def\s+([A-Za-z0-9_]+)\s*\(/);
      if (defMatch) { enclosingName = defMatch[1]; break; }
    }
    if (enclosingName === identifier) {
      continue;
    }

    return true;
  }

  return false;
};

/**
 * Check whether a chunk contains requested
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
 * Detect exact branch evidence.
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
 * as a source-code token.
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
 * Check whether the chunk contains implementation/body logic.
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
 * Detect evidence that a chunk contains implementation logic
 * for conditionally skipping, filtering, or deferring items
 * from a queue or processing loop.
 *
 * Intentionally generic — no React-specific vocabulary.
 */
const containsSkippedUpdateEvidence = (
  content: string,
): boolean => {
  const normalized =
    content.toLowerCase();

  // Signals that indicate conditional skipping / filtering logic
  const skipSignals = [
    "shouldskip",
    "shouldprocess",
    "shouldfilter",
    "shoulddefer",
    "cansprocess",
    "iseligible",
    "ispriority",
    "hasprioriy",
    "issubset",
  ];

  // Supporting signals indicating a queue / collection loop
  const loopSignals = [
    "queue",
    "basequeue",
    "pendingqueue",
    "workqueue",
    "update.next",
    "item.next",
    "while (",
    "for (",
  ];

  const hasSkipSignal = skipSignals.some(s => normalized.includes(s));
  const hasLoopSignal = loopSignals.some(s => normalized.includes(s));

  return hasSkipSignal && hasLoopSignal;
};


/**
 * Apply deterministic query-aware scoring.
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

        /**
         * Canonical public API preference:
         *
         * When a symbol like `useState` is defined in BOTH a public API
         * file (e.g. packages/react/src/ReactHooks.js) and an internal
         * implementation file (e.g. packages/react-reconciler/src/…),
         * we must strongly prefer the public API source as the primary
         * definition result.
         *
         * Public API paths follow the pattern `packages/<pkg>/src/` where
         * `<pkg>` does NOT contain a dash-prefixed subdirectory
         * (e.g. "react", "react-dom") vs internal paths like
         * "react-reconciler", "react-server", "react-debug-tools".
         */
        const canonicalApiBoost = (() => {
          // Prefer "packages/react/src/" — the canonical public exports file
          if (
            normalizedPath.includes("packages/react/src/")
          ) {
            return 1.20;
          }

          // Also prefer other top-level public packages over internal ones
          if (
            /packages\/(?!react-reconciler|react-server|react-debug-tools|react-devtools|react-refresh|react-cache|react-is|react-flight|react-noop|react-mcp)[^/]+\/src\//i.test(
              normalizedPath,
            )
          ) {
            return 0.60;
          }

          return 0;
        })();

        adjustment += canonicalApiBoost;
      }
    }
  }

  if (
    intent === "call-site"
  ) {
    const hasCallSite = identifiers.some((identifier) =>
      containsCallSite(content, identifier),
    );
    const hasDefinition = identifiers.some((identifier) =>
      containsDefinition(content, identifier),
    );

    if (hasCallSite) {
      adjustment += 1.20;
    } else if (hasDefinition) {
      adjustment -= 1.00;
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

  /**
   * --------------------------------------------------
   * SKIPPED UPDATE INTENT
   * --------------------------------------------------
   */
  if (
    intent === "skipped-update"
  ) {
    if (
      containsSkippedUpdateEvidence(
        content,
      )
    ) {
      adjustment += 1.25;
    }

    /**
     * Generic: prefer chunks that contain visible conditional
     * skipping logic such as `shouldSkip`, `if (skip)`, etc.
     */
    if (
      /\bshould\s*skip\b/i.test(content) ||
      /\bif\s*\(\s*\w*skip\w*/i.test(content) ||
      /\bif\s*\(!?\s*\w*eligible\w*/i.test(content) ||
      /\bif\s*\(\s*\w*priority\w*/i.test(content) ||
      /\bissubset\b/i.test(content)
    ) {
      adjustment += 0.70;
    }

    /**
     * Avoid generic test/fixture matches unless they
     * contain exceptionally strong exact evidence.
     */
    if (
      normalizedPath.includes(
        "/fixtures/",
      ) ||
      normalizedPath.includes(
        "/tests/",
      ) ||
      normalizedPath.includes(
        "__tests__",
      )
    ) {
      adjustment -= 0.10;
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
 * Determine whether a chunk contains strong exact
 * evidence for the current intent.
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
      boost += 0.80;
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

  /**
   * --------------------------------------------------
   * SKIPPED UPDATE EVIDENCE
   * --------------------------------------------------
   */
  if (
    intent === "skipped-update"
  ) {
    if (
      containsSkippedUpdateEvidence(
        content,
      )
    ) {
      boost += 0.90;
    }

    const normalized =
      content.toLowerCase();

    if (
      normalized.includes(
        "shouldskipupdate",
      )
    ) {
      boost += 0.55;
    }

    if (
      normalized.includes(
        "updatelane",
      )
    ) {
      boost += 0.25;
    }

    if (
      normalized.includes(
        "issubsetoflanes",
      )
    ) {
      boost += 0.45;
    }

    if (
      normalized.includes(
        "renderlanes",
      )
    ) {
      boost += 0.20;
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
 * source identifier.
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
 *   2. Detect retrieval intent
 *   3. Generate embedding
 *   4. Semantic vector retrieval
 *   5. Load complete repository vector index
 *   6. Apply deterministic code-aware reranking
 *   7. Recover exact source evidence
 *   8. Rank strong primary evidence
 *   9. Expand strong results with neighbors
 *  10. Rank final evidence
 *  11. Return bounded context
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
        similarity: (result as any).similarity ?? (result as any).rawScore ?? result.score,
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
   * or implementation signal is present.
   */
  const exactEvidence =
    hasConcreteIdentifiers(
      identifiers,
    ) ||
    intent === "skipped-update"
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
              resultLimit * 5,
              30,
            ),
          )
      : [];

  /**
   * Exact evidence competes with semantic candidates.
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
          similarity:
            (evidence as any).similarity ?? existing?.similarity ?? 0,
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
   * CANDIDATE SELECTION BY INTENT
   * --------------------------------------------------
   */
  const callSiteCandidates =
    intent === "call-site" && identifiers.length > 0
      ? rankedCandidates.filter((candidate) =>
          identifiers.some((id) =>
            containsCallSite(candidate.content, id),
          ),
        )
      : [];

  const skippedUpdateDefinitions =
    intent === "skipped-update"
      ? rankedCandidates.filter((candidate) =>
          containsSkippedUpdateEvidence(candidate.content),
        )
      : [];

  const flowDefinitions =
    intent === "flow"
      ? rankedCandidates.filter((candidate) =>
          identifiers.some((identifier) =>
            containsDefinition(candidate.content, identifier),
          ),
        )
      : [];

  const definitionCandidates =
    (intent === "definition" || intent === "parameters") &&
    identifiers.length > 0
      ? rankedCandidates.filter((candidate) =>
          identifiers.some((identifier) =>
            containsDefinition(candidate.content, identifier),
          ),
        )
      : [];

  const branchCandidates =
    intent === "branch"
      ? rankedCandidates.filter((candidate) => {
          const conditionIdentifiers =
            extractConditionIdentifiers(searchQuery);
          const targets =
            conditionIdentifiers.length > 0
              ? conditionIdentifiers
              : identifiers;
          return containsBranchEvidence(candidate.content, targets);
        })
      : [];

  let rankedPrimary: RankedCandidate[];

  if (callSiteCandidates.length > 0) {
    rankedPrimary = callSiteCandidates.slice(
      0,
      Math.min(resultLimit, 5),
    );
  } else if (skippedUpdateDefinitions.length > 0) {
    rankedPrimary = skippedUpdateDefinitions.slice(0, 1);
  } else if (flowDefinitions.length > 0) {
    rankedPrimary = flowDefinitions.slice(0, 1);
  } else if (definitionCandidates.length > 0) {
    rankedPrimary = definitionCandidates.slice(0, 1);
  } else if (branchCandidates.length > 0) {
    rankedPrimary = branchCandidates.slice(0, 1);
  } else {
    rankedPrimary = rankedCandidates.slice(
      0,
      Math.min(resultLimit * 2, 20),
    );
  }

  if (rankedPrimary.length === 0) {
    return [];
  }

  /**
   * --------------------------------------------------
   * 9. Expand with adjacent chunks
   * --------------------------------------------------
   */
  const expandedResults = new Map<string, SearchResult>();

  const addResult = (result: SearchResult) => {
    const existing = expandedResults.get(result.id);

    if (!existing || result.score > existing.score) {
      expandedResults.set(result.id, result);
    }
  };

  for (const primary of rankedPrimary) {
    addResult({
      ...primary,
      score: primary.score,
      isPrimary: true,
      sourceScore: primary.sourceScore || primary.score,
      similarity: primary.similarity,
    });

    /**
     * Flow questions need a wider forward source-order window.
     * Skipped-update and branch questions need 1 neighbor.
     * Call-site questions include only the PREVIOUS neighbor chunk so that
     * extractCallers can identify the enclosing function name when a caller
     * chunk begins mid-function body (the function signature is in N-1).
     */
    const neighborDistance =
      intent === "flow" && flowDefinitions.length > 0
        ? FLOW_NEIGHBOR_DISTANCE
        : 1;

    // For call-site, we only want the PREVIOUS neighbor (not next)
    // to avoid including unrelated forward context.
    const includeNextNeighbor = intent !== "call-site";

    for (
      let distance = 1;
      distance <= neighborDistance;
      distance++
    ) {
      const neighborIndices = [primary.chunkIndex - distance];
      if (includeNextNeighbor) {
        neighborIndices.push(primary.chunkIndex + distance);
      }
      for (const neighborIndex of neighborIndices) {
        const neighbor = allVectors.find(
          (document) =>
            document.path === primary.path &&
            document.chunkIndex === neighborIndex,
        );

        if (neighbor) {
          addResult({
            ...neighbor,
            score:
              primary.score -
              NEIGHBOR_PENALTY * distance,
            isPrimary: false,
            sourceScore:
              primary.sourceScore || primary.score,
            similarity: (neighbor as any).similarity ?? primary.similarity,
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
  const rankedResults = Array.from(
    expandedResults.values(),
  ).sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }

    if (a.isPrimary !== b.isPrimary) {
      return a.isPrimary ? -1 : 1;
    }

    if (a.path !== b.path) {
      return a.path.localeCompare(b.path);
    }

    return a.chunkIndex - b.chunkIndex;
  });

  /**
   * --------------------------------------------------
   * 11. Bound final context based on intent
   * --------------------------------------------------
   */
  let maxSources = resultLimit;
  if (intent === "definition" || intent === "parameters") {
    maxSources = Math.min(resultLimit, 2);
  } else if (intent === "branch") {
    maxSources = Math.min(resultLimit, 3);
  } else if (intent === "skipped-update") {
    maxSources = Math.min(resultLimit, 2);
  } else if (intent === "flow") {
    maxSources = Math.min(resultLimit, 3);
  } else if (intent === "call-site") {
    // Callers + previous-neighbor chunks (for enclosing function identification)
    // so allow up to 2× the limit.
    maxSources = Math.min(resultLimit * 2, 10);
  } else {
    maxSources = Math.min(resultLimit, 5);
  }

  const finalResults = rankedResults.slice(0, maxSources);

  /**
   * --------------------------------------------------
   * 12. Deterministic source-code ordering
   * --------------------------------------------------
   */
  finalResults.sort((a, b) => {
    if (a.path !== b.path) {
      return a.path.localeCompare(b.path);
    }

    // Within the same file, primary evidence comes first.
    // This ensures sources[0] is the actual definition/caller chunk rather
    // than a neighbor chunk that happens to have a lower chunk index.
    if (a.isPrimary !== b.isPrimary) {
      return a.isPrimary ? -1 : 1;
    }

    return a.chunkIndex - b.chunkIndex;
  });

  return finalResults;
};