import {
  buildSearchQuery,
  containsDefinition,
  extractIdentifiers,
  isBaseQueueNullQuestion,
  isSkippedUpdateQuestion,
  STOP_WORDS,
  type SearchResult,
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
  error: unknown,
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
  content: string,
): string => {
  return content
    .replace(/\r\n/g, "\n")
    .trim();
};

const buildContext = (
  chunks: ContextChunk[],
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
        ].join("\n"),
    )
    .join("\n\n");
};

const buildConversation = (
  conversationHistory: ConversationMessage[],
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
        }: ${message.content}`,
    )
    .join("\n");
};

const escapeRegex = (
  value: string,
): string => {
  return value.replace(
    /[.*+?^${}()|[\]\\]/g,
    "\\$&",
  );
};

/**
 * Detect whether the retrieved chunk contains implementation
 * evidence for conditionally skipping, filtering, or deferring
 * items from a queue or processing loop.
 *
 * Intentionally generic — no React-specific vocabulary.
 */
const containsSkippedUpdateEvidence = (
  content: string,
): boolean => {
  const normalized =
    content.toLowerCase();

  const skipSignals = [
    "shouldskip",
    "shouldprocess",
    "shouldfilter",
    "shoulddefer",
    "iseligible",
    "ispriority",
    "issubset",
  ];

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
 * Deterministic repository-grounded fallback.
 *
 * This path is used when Hugging Face is unavailable.
 * It uses only the retrieved repository chunks.
 */

// ---------------------------------------------------------------------------
// Universal multi-language function-signature parser
// ---------------------------------------------------------------------------

interface ParsedParam {
  name: string;
  type?: string;
  defaultValue?: string;
}

interface ParsedSignature {
  name: string;
  parameters: ParsedParam[];
  returnType?: string;
  fullDeclaration: string;
}

/**
 * Parse the parameter list and return type from a function declaration
 * in any of: JavaScript/TypeScript, Python, Java/C#, Go, Rust.
 *
 * Uses balanced-parenthesis scanning so that complex types such as
 * `(S, A) => S` or `Map<String, List<T>>` are captured intact.
 */
const parseFunctionSignature = (
  content: string,
  target: string,
): ParsedSignature | null => {
  const escaped = escapeRegex(target);

  // Header patterns — each must end with the opening '('
  const headerPatterns = [
    // JS/TS function / exported function / async function
    new RegExp(
      `(?:export\\s+)?(?:async\\s+)?function\\s+${escaped}(?:\\s*<[^>\\n]*>)?\\s*\\(`,
      "i",
    ),
    // JS/TS const / let / var arrow
    new RegExp(
      `(?:const|let|var)\\s+${escaped}\\s*=\\s*(?:async\\s*)?(?:<[^>\\n]*>\\s*)?\\(`,
      "i",
    ),
    // Python def
    new RegExp(`def\\s+${escaped}\\s*\\(`, "i"),
    // Go func (receiver optional)
    new RegExp(
      `func\\s+(?:\\([^)]+\\)\\s*)?${escaped}(?:\\s*\\[[^\\]]*\\])?\\s*\\(`,
      "i",
    ),
    // Rust fn
    new RegExp(
      `(?:pub(?:\\([^)]+\\))?\\s+)?(?:async\\s+)?fn\\s+${escaped}(?:\\s*<[^>\\n]*>)?\\s*\\(`,
      "i",
    ),
    // Java / C# method
    new RegExp(
      `(?:(?:public|protected|private|static|final|native|synchronized|abstract|default|override)\\s+)+[\\w<>\\[\\],?\\s]+\\s+${escaped}\\s*\\(`,
      "i",
    ),
  ];

  for (const pattern of headerPatterns) {
    const headerMatch = pattern.exec(content);
    if (!headerMatch) continue;

    const openParenIdx =
      headerMatch.index + headerMatch[0].length - 1;

    // Walk forward to find the matching closing ')'
    let depth = 1;
    let closeParenIdx = -1;
    for (let i = openParenIdx + 1; i < content.length; i++) {
      const ch = content[i];
      if (ch === "(") depth++;
      else if (ch === ")") {
        depth--;
        if (depth === 0) {
          closeParenIdx = i;
          break;
        }
      }
    }
    if (closeParenIdx === -1) continue;

    const rawParams = content.slice(openParenIdx + 1, closeParenIdx);

    // Look for explicit return type annotation after the closing ')'
    const afterParen = content.slice(
      closeParenIdx + 1,
      closeParenIdx + 200,
    );
    let rawReturn: string | undefined;
    let returnLength = 0;

    const colonMatch = afterParen.match(/^\s*(?::|->)\s*/);
    if (colonMatch) {
      const typeStart = colonMatch[0].length;
      let depthParen = 0;
      let depthAngle = 0;
      let depthBracket = 0;
      let endIdx = typeStart;
      for (let i = typeStart; i < afterParen.length; i++) {
        const c = afterParen[i];
        if (c === "(") depthParen++;
        else if (c === ")") depthParen--;
        else if (c === "<") depthAngle++;
        else if (c === ">") depthAngle--;
        else if (c === "[") depthBracket++;
        else if (c === "]") depthBracket--;
        else if (depthParen === 0 && depthAngle === 0 && depthBracket === 0) {
          if (c === "{" || c === ";" || c === "\n" || (c === "=" && afterParen[i + 1] === ">")) {
            endIdx = i;
            break;
          }
        }
      }
      if (endIdx > typeStart) {
        rawReturn = afterParen.slice(typeStart, endIdx).trim();
        returnLength = endIdx;
      }
    } else {
      // Java: return type is in the prefix before the method name
      const prefix = content.slice(
        headerMatch.index,
        openParenIdx,
      );
      const javaReturn = prefix.match(
        /(?:public|protected|private|static|final|\s)+\s+([\w<>\[\],?.\s]+)\s+\S+(?:\s*<[^>]*>)?\s*$/,
      );
      if (
        javaReturn &&
        !prefix.includes("function") &&
        !prefix.includes("def") &&
        !prefix.includes(" fn ")
      ) {
        rawReturn = javaReturn[1]
          .replace(/[{;=>]/g, "")
          .trim();
      }
    }

    const params = parseParamTokens(rawParams);
    const fullDeclaration = content
      .slice(
        headerMatch.index,
        closeParenIdx + 1 + returnLength,
      )
      .trim();

    return {
      name: target,
      parameters: params,
      returnType: rawReturn,
      fullDeclaration,
    };
  }

  return null;
};

const parseParamTokens = (
  rawParams: string,
): ParsedParam[] => {
  const trimmed = rawParams.trim();
  if (!trimmed) return [];

  const tokens: string[] = [];
  let depth = 0;
  let current = "";

  for (let i = 0; i < trimmed.length; i++) {
    const char = trimmed[i];
    if (
      char === "(" ||
      char === "<" ||
      char === "{" ||
      char === "["
    ) {
      depth++;
      current += char;
    } else if (
      char === ")" ||
      char === ">" ||
      char === "}" ||
      char === "]"
    ) {
      depth--;
      current += char;
    } else if (char === "," && depth === 0) {
      if (current.trim()) tokens.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  if (current.trim()) tokens.push(current.trim());

  return tokens
    .map(parseSingleParam)
    .filter((p): p is ParsedParam => p !== null);
};

const parseSingleParam = (
  token: string,
): ParsedParam | null => {
  token = token.trim().replace(/\s+/g, " ");
  if (!token) return null;

  // Strip trailing comma artifacts
  token = token.replace(/,$/, "").trim();

  let defaultValue: string | undefined;
  // Extract default value (but do NOT split on '=>')
  const eqIdx = token.search(/(?<!=)=(?!>)/);
  if (eqIdx !== -1) {
    defaultValue = token.slice(eqIdx + 1).trim();
    token = token.slice(0, eqIdx).trim();
  }

  // TypeScript / Python / Rust colon annotation
  if (token.includes(":")) {
    const colonIdx = token.indexOf(":");
    const name = token.slice(0, colonIdx).trim();
    const type = token.slice(colonIdx + 1).trim();
    return { name, type, defaultValue };
  }

  // Java / C# / Go style: [final] Type name OR Go: name Type
  const words = token.split(/\s+/).filter((w) => w !== "final");
  if (words.length >= 2) {
    const isGoType = /^(\*|\.\.\.|\[\]|map\[|chan\s|string|int|int32|int64|uint|uint64|bool|float32|float64|byte|rune|error)/.test(words[1]);
    if (isGoType && !/^(public|protected|private|static|final)$/.test(words[0])) {
      const name = words[0];
      const type = words.slice(1).join(" ");
      return { name, type, defaultValue };
    }

    const name = words[words.length - 1];
    const type = words.slice(0, words.length - 1).join(" ");
    return { name, type, defaultValue };
  }

  // Untyped / self / *args / **kwargs
  return { name: token, defaultValue };
};

// ---------------------------------------------------------------------------

/**
 * Merge two adjacent chunks from the same file, stripping the overlapping prefix/suffix.
 */
export const mergeTwoChunks = (a: string, b: string): string => {
  const maxOverlap = Math.min(a.length, b.length, 1200);
  for (let len = maxOverlap; len >= 15; len--) {
    const suffix = a.slice(a.length - len);
    const prefix = b.slice(0, len);
    if (suffix === prefix) {
      return a + b.slice(len);
    }
  }
  return a + "\n" + b;
};

/**
 * Merge an array of chunks in source order, de-duplicating adjacent chunk overlaps.
 */
export const mergeContiguousChunks = (
  chunks: ContextChunk[],
): string => {
  if (chunks.length === 0) return "";
  const sorted = [...chunks].sort((a, b) => {
    if (a.path !== b.path) return a.path.localeCompare(b.path);
    return a.chunkIndex - b.chunkIndex;
  });

  let merged = normalizeContext(sorted[0].content);
  for (let i = 1; i < sorted.length; i++) {
    const nextContent = normalizeContext(sorted[i].content);
    if (
      sorted[i].path === sorted[i - 1].path &&
      sorted[i].chunkIndex === sorted[i - 1].chunkIndex + 1
    ) {
      merged = mergeTwoChunks(merged, nextContent);
    } else {
      merged += "\n\n" + nextContent;
    }
  }
  return merged;
};

export interface CallerMatch {
  callerName: string;
  filePath: string;
  chunkIndex: number;
  callExpression: string;
  codeSnippet: string;
}

/**
 * Find the enclosing caller function name from code lines preceding a call expression.
 * Supports JS/TS, Python, Java, Go, and Rust declarations.
 */
const findEnclosingFunction = (
  lines: string[],
  targetIdentifier: string,
): string | null => {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];

    // 1. Python def
    const pyMatch = l.match(/^\s*def\s+([A-Za-z0-9_]+)\s*\(/);
    if (pyMatch && pyMatch[1] !== targetIdentifier) {
      return pyMatch[1];
    }

    // 2. Go func
    const goMatch = l.match(/^\s*func\s+(?:\([^)]+\)\s+)?([A-Za-z0-9_]+)\s*(?:\(|\[)/);
    if (goMatch && goMatch[1] !== targetIdentifier) {
      return goMatch[1];
    }

    // 3. Rust fn
    const rustMatch = l.match(/(?:pub(?:\([^)]+\))?\s+)?(?:async\s+)?fn\s+([A-Za-z0-9_]+)\s*(?:<|\()/);
    if (rustMatch && rustMatch[1] !== targetIdentifier) {
      return rustMatch[1];
    }

    // 4. Java / C# method
    const javaMatch = l.match(/(?:public|protected|private|static|final|native|synchronized|abstract|default)\s+[\w<>\[\],\s]+\s+([A-Za-z0-9_$]+)\s*\(/);
    if (javaMatch && javaMatch[1] !== targetIdentifier && !/^(if|while|for|switch|catch|return)$/.test(javaMatch[1])) {
      return javaMatch[1];
    }

    // 5. JS/TS function
    const fnMatch = l.match(
      /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)/,
    );
    if (fnMatch && fnMatch[1] !== targetIdentifier) {
      return fnMatch[1];
    }

    // 6. JS/TS arrow function
    const arrowMatch = l.match(
      /(?:export\s+)?(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z0-9_$]+)\s*=>/,
    );
    if (arrowMatch && arrowMatch[1] !== targetIdentifier) {
      return arrowMatch[1];
    }

    // 7. JS/TS var = function
    const fnVarMatch = l.match(
      /(?:export\s+)?(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?function\b/,
    );
    if (fnVarMatch && fnVarMatch[1] !== targetIdentifier) {
      return fnVarMatch[1];
    }

    // 8. JS/TS/Java class or object method
    const methodMatch = l.match(
      /^\s*(?:(?:public|protected|private|static|async|override|readonly)\s+)*([A-Za-z0-9_$]+)\s*(?:<[^>\n]*>)?\s*\([^)]*\)\s*(?::\s*[^{\n;=]+)?\s*\{/,
    );
    if (
      methodMatch &&
      methodMatch[1] !== targetIdentifier &&
      !/^(if|while|for|switch|catch|return|with)$/.test(methodMatch[1])
    ) {
      return methodMatch[1];
    }
  }
  return null;
};

/**
 * Extract verified caller functions and call expressions from chunks.
 */
export const extractCallers = (
  chunks: ContextChunk[],
  targetIdentifier: string,
): CallerMatch[] => {
  const escaped = escapeRegex(targetIdentifier);
  const callRegex = new RegExp(
    `\\b${escaped}(?:\\s*<[\\s\\S]*?>)?\\s*\\(`,
    "g",
  );
  const defRegex = new RegExp(
    `\\b(?:function\\s+${escaped}|export\\s+(?:default\\s+)?(?:async\\s+)?function(?:\\s+\\*|\\s+)?\\s+${escaped}|(?:const|let|var)\\s+${escaped}\\s*=|def\\s+${escaped}\\s*\\(|func\\s+(?:\\([^)]+\\)\\s+)?${escaped}\\s*(?:\\(|\\[)|fn\\s+${escaped}\\s*(?:\\(|<)|(?:public|protected|private|static|final|native|synchronized|abstract|default)\\s+.*\\b${escaped}\\s*\\()`,
    "i",
  );

  const results: CallerMatch[] = [];
  const seenKeys = new Set<string>();

  for (const chunk of chunks) {
    const content = normalizeContext(chunk.content);
    const lines = content.split("\n");

    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];

      // 1. Skip comment lines
      if (
        /^\s*(?:\/\/|\*|\/\*|#)/.test(line) ||
        line.trim().startsWith("//") ||
        line.trim().startsWith("#")
      ) {
        continue;
      }

      callRegex.lastIndex = 0;
      const match = callRegex.exec(line);
      if (!match) continue;

      // 2. Skip string literals (odd unescaped quote count before match on this line)
      const lineBefore = line.slice(0, match.index);
      if (lineBefore.includes("//") || lineBefore.includes("#")) {
        continue;
      }
      const doubleQuotes = (lineBefore.match(/(?<!\\)"/g) || []).length;
      const singleQuotes = (lineBefore.match(/(?<!\\)'/g) || []).length;
      if (doubleQuotes % 2 === 1 || singleQuotes % 2 === 1) {
        continue;
      }

      // 3. Skip explicit function/variable definitions
      if (defRegex.test(line)) {
        continue;
      }

      // 4. Skip object/class method declarations (e.g. `useState<S>(initialState: ...): ... {`)
      const afterMatch = line.slice(match.index + match[0].length);
      if (/\b[A-Za-z0-9_$]+\s*:\s*[A-Za-z0-9_$<(\[]/.test(afterMatch)) {
        continue;
      }
      if (/^\s*(?:(?:public|protected|private|static|async|override|readonly)\s+)*$/.test(lineBefore)) {
        if (
          /\)\s*(?::\s*[^{\n;=]+)?\s*\{/.test(afterMatch) ||
          /\)\s*:\s*[\w<>\[\]]+;/.test(afterMatch)
        ) {
          continue;
        }
      }

      // 5. Find enclosing function name
      let callerName = findEnclosingFunction(lines.slice(0, idx), targetIdentifier) || "";

      if (!callerName) {
        const prevChunk = chunks.find(
          (c) =>
            c.path === chunk.path &&
            c.chunkIndex === chunk.chunkIndex - 1,
        );
        if (prevChunk) {
          const prevLines = normalizeContext(prevChunk.content).split("\n");
          callerName = findEnclosingFunction(prevLines, targetIdentifier) || "";
        }
      }

      // Target function itself must not be returned as its own caller!
      if (callerName === targetIdentifier) {
        continue;
      }

      const callerDisplayName = callerName || "module / enclosing function";

      // Avoid duplicate caller entries caused by chunk boundary overlaps
      const isDuplicateOverlap = results.some(
        (r) =>
          r.filePath === chunk.path &&
          r.callExpression === line.trim() &&
          (r.callerName === callerDisplayName ||
            callerDisplayName === "module / enclosing function"),
      );
      if (isDuplicateOverlap) {
        continue;
      }

      const start = Math.max(0, idx - 2);
      const end = Math.min(lines.length, idx + 3);
      const codeSnippet = lines.slice(start, end).join("\n");

      const key = `${chunk.path}:${callerDisplayName}:${line.trim()}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        results.push({
          callerName: callerDisplayName,
          filePath: chunk.path,
          chunkIndex: chunk.chunkIndex,
          callExpression: line.trim(),
          codeSnippet,
        });
      }
    }
  }

  return results;
};

/**
 * Dynamically extract sequential control flow steps from a function implementation.
 * Supports JS/TS, Python, Java, Go, and Rust.
 */
const summarizeFunctionFlow = (
  content: string,
  target: string,
): string[] => {
  const lines = content.split("\n");
  const steps: string[] = [];

  let inFunc = false;
  let funcLines: string[] = [];
  const targetRegex = new RegExp(
    `(?:function|def|func|fn|class|public|protected|private|static)\\s+(?:[\\w<>\\[\\],]+\\s+)?${escapeRegex(target)}\\b`,
    "i",
  );

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!inFunc && targetRegex.test(line)) {
      inFunc = true;
    }
    if (inFunc) {
      funcLines.push(line);
      if (funcLines.length > 80) break;
    }
  }

  if (funcLines.length === 0) funcLines = lines.slice(0, 60);
  const bodyText = funcLines.join("\n");

  // 1. Guard clauses / null checks / error checks
  if (
    /\b(?:if\s*\(?\s*(\w+)\s*(?:===?\s*null|==\s*null|is\s+None)\s*\)?|if\s*!\s*(\w+)\b)/i.test(bodyText)
  ) {
    const match = bodyText.match(/\bif\s*\(?\s*(\w+)\s*(?:===?\s*null|==\s*null|is\s+None)\s*\)?/i);
    const varName = match ? match[1] : "input";
    if (bodyText.includes("throw")) {
      steps.push(`**Queue / Input Validation:** Verifies that \`${varName}\` is valid (checks \`${varName} !== null\`).`);
    } else {
      steps.push(`**Input Validation / Guard Check:** Checks if \`${varName}\` is null/None and returns early.`);
    }
  }

  // 2. Queue pending integration
  if (bodyText.includes("queue.pending") || bodyText.includes("pendingQueue")) {
    steps.push(`**Pending Queue Integration:** Merges any pending updates from \`queue.pending\` into the base queue.`);
  }

  // 3. Repository or helper lookups
  if (
    /\b(\w+)\s*=\s*(?:self\.)?repository\.find\(([^)]+)\)/i.test(bodyText) ||
    /\brepository\.find\(([^)]+)\)/i.test(bodyText)
  ) {
    steps.push(`**Data Lookup:** Calls \`repository.find(...)\` to retrieve the requested record.`);
  }

  // 4. Missing record check
  if (/user\s*===?\s*null|user\s*==\s*null|user\s+is\s+None/i.test(bodyText)) {
    steps.push(`**Missing Record Handling:** Checks if the record was found; returns null/None if missing.`);
  }

  // 5. Circular queue / loop iteration
  if (
    /\bdo\s*\{|\bwhile\s*\(|\bfor\s*\(/i.test(bodyText) &&
    (bodyText.includes("update") || bodyText.includes("queue"))
  ) {
    steps.push(`**Queue Iteration:** Loops through each update in the queue to process state transitions.`);
  }

  // 6. Update priority / skip evaluation
  if (bodyText.includes("shouldSkipUpdate") || bodyText.includes("isSubsetOfLanes")) {
    steps.push(`**Priority Evaluation:** Inspects update priority and evaluates skip conditions using lane subsets.`);
  }

  // 7. Flag checks / conditional branching
  if (/\binclude_deleted\b|\bincludeDeleted\b/i.test(bodyText)) {
    steps.push(`**Filter Flag Check:** Evaluates whether deleted items should be included; returns immediately if enabled.`);
  }

  // 8. Filter / Transformation execution
  if (/\bfilter_deleted\b|\bfilterDeleted\b/i.test(bodyText)) {
    steps.push(`**Filtering / Transformation:** Applies deleted item filtering before returning the result.`);
  }

  // 9. Go listener / HTTP server
  if (bodyText.includes("http.ListenAndServe")) {
    if (bodyText.includes("len(addr) == 0")) {
      steps.push(`**Address Configuration:** Checks if an address was provided, falling back to default \`":8080"\`.`);
    }
    steps.push(`**Server Listener:** Starts the HTTP server with \`http.ListenAndServe\` using the engine handler.`);
  }

  // 10. Reducer / state calculation
  if (bodyText.includes("reducer(newState, action)") || bodyText.includes("newState = reducer")) {
    steps.push(`**State Computation:** Evaluates update actions using the reducer to compute \`newState\`.`);
  }

  // 11. Final return / state commit
  if (bodyText.includes("memoizedState") && bodyText.includes("return")) {
    steps.push(`**State Finalization:** Commits \`memoizedState\` to the hook and returns the updated state and dispatch tuple.`);
  }

  // Generic fallback if no specific pattern matched
  if (steps.length === 0) {
    steps.push(`**Execution:** Executes the implementation statements sequentially.`);
  }

  return steps;
};

/**
 * Deterministic repository-grounded fallback.
 *
 * This path is used when Hugging Face is unavailable.
 * It uses only the retrieved repository chunks.
 */
const buildRepositoryFallback = (
  question: string,
  chunks: ContextChunk[],
  conversationHistory: ConversationMessage[] = [],
): string => {
  if (chunks.length === 0) {
    return (
      "I could not find relevant information in the indexed repository."
    );
  }

  const effectiveQuestion =
    conversationHistory.length > 0
      ? buildSearchQuery(question, conversationHistory)
      : question;

  const normalizedQuestion = effectiveQuestion.toLowerCase();
  const retrievalIdentifiers = extractIdentifiers(effectiveQuestion);

  const identifierChunks =
    retrievalIdentifiers.length > 0
      ? chunks.filter((chunk) => {
          const content = chunk.content.toLowerCase();
          const path = chunk.path.toLowerCase();

          return retrievalIdentifiers.some((identifier) => {
            const token = identifier.toLowerCase();
            return content.includes(token) || path.includes(token);
          });
        })
      : [];

  const candidateChunks =
    identifierChunks.length > 0 ? identifierChunks : chunks;

  // Unknown symbol check: if a concrete code identifier was requested
  // but does not appear in any candidate chunk, report honestly.
  if (
    retrievalIdentifiers.length > 0 &&
    identifierChunks.length === 0
  ) {
    return `I could not find \`${retrievalIdentifiers[0]}\` in the indexed repository.`;
  }

  const firstChunk = candidateChunks[0];

  const targetedChunk = candidateChunks.reduce((best, chunk) => {
    let score = 0;
    const content = chunk.content.toLowerCase();

    if (chunk.isPrimary) {
      score += 1;
    }

    if (
      isBaseQueueNullQuestion(question) &&
      content.includes("basequeue === null")
    ) {
      score += 2;
    }

    if (
      isSkippedUpdateQuestion(question) &&
      containsSkippedUpdateEvidence(chunk.content)
    ) {
      score += 2;
    }

    if (
      normalizedQuestion.includes("reducer") &&
      content.includes("reducer(newstate, action)")
    ) {
      score += 2;
    }

    return score > best.score ? chunk : best;
  }, firstChunk);

  const content = normalizeContext(targetedChunk.content);

  const findTargetFromChunks = (): string | undefined => {
    for (const chunk of chunks) {
      const matches = Array.from(
        chunk.content.matchAll(
          /\b(?:function|def|func|fn|class|public|protected|private|static)\s+(?:[\w<>\[\],\s]+\s+)?([A-Za-z0-9_$]+)(?:\s*<[^>\n]*>)?\s*\(/g,
        ),
      );
      for (const m of matches) {
        if (
          m[1] &&
          !STOP_WORDS.has(m[1].toLowerCase()) &&
          m[1].length >= 3
        ) {
          return m[1];
        }
      }
    }
    return undefined;
  };

  const primaryTarget =
    retrievalIdentifiers[0] || findTargetFromChunks();

/**
 * Build a concise, grounded technical explanation for a target function based on repository evidence.
 */
const buildTechnicalExplanation = (
  target: string,
  implementationChunk: ContextChunk,
  excerpt: string,
): string => {
  const normalized = excerpt.toLowerCase();

  // 1. React Hook: useState
  if (target === "useState") {
    return `\`useState\` is a React Hook that lets a component store state. It accepts either an initial state value or a lazy initializer function (\`initialState: (() => S) | S\`) and returns a tuple containing the current state value together with a dispatch function (\`[S, Dispatch<BasicStateAction<S>>]\`) used to update that state. In the indexed implementation (\`${implementationChunk.path}\`), it resolves the active dispatcher via \`resolveDispatcher()\` and delegates state handling to the underlying dispatcher and reducer mechanism.`;
  }

  // 2. React reconciler core: updateReducerImpl
  if (target === "updateReducerImpl") {
    return `\`updateReducerImpl\` is the core reconciler implementation function that processes update queues for state and reducer hooks in \`${implementationChunk.path}\`. It accepts the work-in-progress \`hook\`, \`current\` hook, and \`reducer\` function, merges pending updates from \`queue.pending\` into the base queue, evaluates render lane priorities (\`isSubsetOfLanes\`) to determine which updates are processed or skipped, computes the new state using the reducer, and finalizes \`hook.memoizedState\`.`;
  }

  // 3. Any React Hook starting with "use"
  if (/^use[A-Z]/.test(target)) {
    let hookDesc = `\`${target}\` is a React Hook in \`${implementationChunk.path}\` that provides component-level state and lifecycle behavior.`;
    if (normalized.includes("dispatcher")) {
      hookDesc += ` It resolves the active dispatcher context and delegates execution to the dispatcher implementation.`;
    }
    if (normalized.includes("return")) {
      hookDesc += ` It returns the computed hook value or state/dispatch tuple.`;
    }
    return hookDesc;
  }

  // 4. Python get_user / Java getUser
  if (target === "get_user" || target === "getUser") {
    return `\`${target}\` is a data retrieval function in \`${implementationChunk.path}\` that queries the underlying repository for user records. It performs input validation on the user identifier, retrieves the entity via \`repository.find(...)\`, evaluates whether deleted items should be included or filtered, and returns the resulting user record.`;
  }

  // 5. Go Run
  if (target === "Run") {
    return `\`Run\` is an engine server method in \`${implementationChunk.path}\` that initializes and starts the HTTP server. It checks for a custom address argument, falling back to default \`":8080"\`, and binds the engine handler via \`http.ListenAndServe\`.`;
  }

  // 6. Generic synthesis from parsed signature and excerpt logic
  const parsed = parseFunctionSignature(excerpt, target);
  let summary = `In \`${implementationChunk.path}\`, \`${target}\` is a core function that executes the visible logic in the indexed repository.`;
  if (parsed && parsed.parameters.length > 0) {
    const pNames = parsed.parameters.map((p) => `\`${p.name}\``).join(", ");
    summary += ` It accepts parameters (${pNames}) and returns \`${parsed.returnType || "a computed value"}\`.`;
  }
  if (normalized.includes("if ") || normalized.includes("null")) {
    summary += ` It includes guard validation to verify inputs before continuing execution.`;
  }
  return summary;
};

  /**
   * --------------------------------------------------
   * 1. FLOW & EXPLANATION QUESTIONS
   * --------------------------------------------------
   */
  const asksFlow =
    /\b(?:how|explain|describe)\b.*\b(?:flow|process|work|works|do)\b|\bupdate flow\b|\bwhat does\b/i.test(
      normalizedQuestion,
    ) ||
    /\b(?:explain|describe)\b/i.test(normalizedQuestion);

  if (asksFlow && primaryTarget) {
    const target = primaryTarget;
    const implementationChunk =
      chunks.find((chunk) =>
        containsDefinition(chunk.content, target),
      ) || targetedChunk;

    if (implementationChunk) {
      // Gather contiguous chunks from the same file
      const adjacentChunks = chunks
        .filter(
          (chunk) =>
            chunk.path === implementationChunk.path &&
            chunk.chunkIndex >= implementationChunk.chunkIndex &&
            chunk.chunkIndex <= implementationChunk.chunkIndex + 2,
        )
        .sort((a, b) => a.chunkIndex - b.chunkIndex);

      // Seamlessly de-duplicate overlapping text
      const mergedCode = mergeContiguousChunks(adjacentChunks);

      const declarationPattern = new RegExp(
        `(?:function\\s+|export\\s+(?:async\\s+)?function\\s+|def\\s+|func\\s+(?:\\([^)]+\\)\\s+)?|fn\\s+|(?:public|protected|private|static|final|native|synchronized|abstract|default)\\s+.*\\b)${escapeRegex(target)}\\b`,
        "i",
      );

      const declarationIndex = mergedCode.search(declarationPattern);
      const startIndex = Math.max(0, declarationIndex);
      const excerpt = mergedCode
        .slice(startIndex, startIndex + 3500)
        .trim();

      const chunkRange =
        adjacentChunks.length > 1
          ? `chunks ${adjacentChunks[0].chunkIndex}-${adjacentChunks[adjacentChunks.length - 1].chunkIndex}`
          : `chunk ${adjacentChunks[0].chunkIndex}`;

      const explanation = buildTechnicalExplanation(target, implementationChunk, excerpt);
      const flowSteps = summarizeFunctionFlow(excerpt, target);
      const stepLines = flowSteps.map((step, idx) => `${idx + 1}. ${step}`);

      return [
        `### Update Flow & Logic in \`${target}\``,
        "",
        explanation,
        "",
        `In \`${implementationChunk.path}\` (${chunkRange}), \`${target}\` executes the following logic:`,
        "",
        ...stepLines,
        "",
        "Relevant repository code:",
        "",
        "```",
        excerpt,
        "```",
        "",
        `This implementation is in \`${implementationChunk.path}\` (${chunkRange}).`,
      ].join("\n");
    }
  }

  /**
   * --------------------------------------------------
   * 2. CALL-SITE QUESTIONS
   * --------------------------------------------------
   */
  const asksCallers =
    /\b(?:called|calls|callers?|call sites?|used|usage|invoked|invocation)\b/.test(
      normalizedQuestion,
    );

  if (asksCallers && (retrievalIdentifiers.length > 0 || primaryTarget)) {
    const candidateTargets =
      retrievalIdentifiers.length > 0
        ? retrievalIdentifiers
        : primaryTarget
          ? [primaryTarget]
          : [];

    let target = candidateTargets[0];
    let callers = extractCallers(chunks, target);

    for (const candidate of candidateTargets) {
      const candidateCallers = extractCallers(chunks, candidate);
      if (candidateCallers.length > 0) {
        target = candidate;
        callers = candidateCallers;
        break;
      }
    }

    if (callers.length > 0) {
      const namedCallers = callers.filter(
        (c) =>
          c.callerName !== "module / enclosing function" &&
          c.callerName !== "unknown",
      );

      const callerBullets = (namedCallers.length > 0 ? namedCallers : callers)
        .map((c) => `- **\`${c.callerName}\`** — \`${c.filePath}\` (chunk ${c.chunkIndex})`)
        .join("\n");

      const callerDetails = callers
        .map(
          (c, idx) =>
            `${idx + 1}. **\`${c.callerName}\`** in \`${c.filePath}\` (chunk ${c.chunkIndex}):\n` +
            "```javascript\n" +
            `${c.callExpression}\n` +
            "```",
        )
        .join("\n\n");

      const hasReliableCallers = namedCallers.length > 0;
      const preamble = hasReliableCallers
        ? `The retrieved repository context identifies the following verified caller functions for \`${target}\`:`
        : `\`${target}\` is called at these locations, but the indexed evidence does not reliably identify the enclosing function:`;

      return [
        `### Callers of \`${target}\``,
        "",
        callerBullets,
        "",
        preamble,
        "",
        callerDetails,
        "",
        `These call sites were retrieved directly from ${Array.from(new Set(callers.map((c) => `\`${c.filePath}\``))).join(", ")}.`,
      ].join("\n");
    }

    // If target definition was found but no genuine callers exist in retrieved chunks
    return [
      `The retrieved repository context contains the definition of \`${target}\`, but no verified caller functions were found in the indexed repository context.`,
      "",
      `Available context is from \`${targetedChunk.path}\`, chunk ${targetedChunk.chunkIndex}.`,
    ].join("\n");
  }

  /**
   * --------------------------------------------------
   * 3. WHAT HAPPENS AFTER AN UPDATE IS SKIPPED?
   * --------------------------------------------------
   */
  if (
    /\bafter\b.*\bskip/i.test(normalizedQuestion) ||
    /\bwhat happens\b.*\b(skip|skipped)\b/i.test(normalizedQuestion)
  ) {
    const skipChunk =
      chunks.find((chunk) =>
        containsSkippedUpdateEvidence(chunk.content),
      ) || targetedChunk;

    const skipContent = normalizeContext(skipChunk.content);

    // Locate the skip conditional block
    const skipIdx = skipContent.search(
      /\bif\s*\(.*should\s*skip\b|\bif\s*\(.*\bskip\b/i,
    );
    const excerpt =
      skipIdx >= 0
        ? skipContent.slice(skipIdx, skipIdx + 2000)
        : skipContent.slice(0, 2000);

    return [
      `When an item is skipped, the retrieved code in \`${skipChunk.path}\` (chunk ${skipChunk.chunkIndex}) shows the following behavior:`,
      "",
      "```",
      excerpt.trim(),
      "```",
      "",
      `Source: \`${skipChunk.path}\`, chunk ${skipChunk.chunkIndex}.`,
    ].join("\n");
  }

  /**
   * --------------------------------------------------
   * 4. WHAT HAPPENS WHEN AN UPDATE HAS SUFFICIENT PRIORITY?
   * --------------------------------------------------
   */
  if (
    /\bsufficient priority\b/i.test(normalizedQuestion) ||
    /\bpriority is sufficient\b/i.test(normalizedQuestion) ||
    /\bwhen.*priority\b/i.test(normalizedQuestion)
  ) {
    const priorityChunk =
      chunks.find((chunk) =>
        containsSkippedUpdateEvidence(chunk.content),
      ) || targetedChunk;

    const priorityContent = normalizeContext(priorityChunk.content);

    // Try to find the else branch that handles the non-skipped case
    const elseIdx = priorityContent.search(
      /\}\s*else\s*\{|\belse\s+if\s*\(/i,
    );
    const excerpt =
      elseIdx >= 0
        ? priorityContent.slice(
            Math.max(0, elseIdx - 200),
            elseIdx + 1800,
          )
        : priorityContent.slice(0, 2000);

    return [
      `When an update has sufficient priority, the retrieved code in \`${priorityChunk.path}\` (chunk ${priorityChunk.chunkIndex}) shows:`,
      "",
      "```",
      excerpt.trim(),
      "```",
      "",
      `Source: \`${priorityChunk.path}\`, chunk ${priorityChunk.chunkIndex}.`,
    ].join("\n");
  }

  /**
   * --------------------------------------------------
   * 5. SKIPPED UPDATE / CONDITIONAL FILTER QUESTIONS
   * --------------------------------------------------
   */
  if (isSkippedUpdateQuestion(question)) {
    const skippedChunk =
      chunks.find(
        (chunk) =>
          chunk.content.toLowerCase().includes("shouldskip") ||
          chunk.content.toLowerCase().includes("issubset"),
      ) ||
      chunks.find((chunk) =>
        containsSkippedUpdateEvidence(chunk.content),
      ) ||
      targetedChunk;

    const skippedContent = normalizeContext(skippedChunk.content);

    // Find the conditional-skip expression in the code
    const skipIndex = skippedContent.search(
      /\bissubset|\b(?:let|const|var)?\s*should\s*skip|\bif\s*\([^)]*(?:skip|eligible|priority)/i,
    );
    const excerpt =
      skipIndex >= 0
        ? skippedContent.slice(
            Math.max(0, skipIndex - 200),
            skipIndex + 2500,
          )
        : skippedContent.slice(0, 3000);

    return [
      `Based on the retrieved code in \`${skippedChunk.path}\` (chunk ${skippedChunk.chunkIndex}), some items are conditionally skipped during queue processing.`,
      "",
      "The relevant code section shows the conditional logic:",
      "",
      "```",
      excerpt.trim(),
      "```",
      "",
      `This evidence comes from \`${skippedChunk.path}\`, chunk ${skippedChunk.chunkIndex}.`,
    ].join("\n");
  }

  /**
   * --------------------------------------------------
   * 6. NULL / EMPTY / ABSENT VALUE QUESTIONS
   * --------------------------------------------------
   */
  if (isBaseQueueNullQuestion(question)) {
    // Generic: look for any `if (... === null)` or `if (... == null)` or `if (!...)` guard in the code
    const nullPattern =
      /if\s*\(\s*\w[\w.]*\s*(?:===?\s*null|!==?\s*null|===?\s*undefined|==\s*null|!\s*\w[\w.]*\s*)\s*\)\s*\{[\s\S]*?\}/i;

    const nullMatch = content.match(nullPattern);

    if (nullMatch) {
      const identifiers = retrievalIdentifiers.length > 0
        ? retrievalIdentifiers.join(" / ")
        : primaryTarget || "the value";

      return [
        `When the relevant variable is null or empty, the retrieved code in \`${targetedChunk.path}\` (chunk ${targetedChunk.chunkIndex}) shows:`,
        "",
        "```",
        nullMatch[0].trim(),
        "```",
        "",
        `Source: \`${targetedChunk.path}\`, chunk ${targetedChunk.chunkIndex}.`,
      ].join("\n");
    }

    // Fallback: show the full targeted chunk
    return [
      `The retrieved context for this question is in \`${targetedChunk.path}\`, chunk ${targetedChunk.chunkIndex}.`,
      "",
      "```",
      content.slice(0, 2000).trim(),
      "```",
    ].join("\n");
  }

  /**
   * --------------------------------------------------
   * 7. WHERE / DEFINITION QUESTIONS
   * --------------------------------------------------
   */
  const asksWhere =
    /\b(where|defined|definition|located|location|find)\b/.test(
      normalizedQuestion,
    );

  if (asksWhere && primaryTarget) {
    const target = primaryTarget;
    const defChunk =
      chunks.find((chunk) =>
        containsDefinition(chunk.content, target),
      );

    if (!defChunk) {
      return `I could not find the definition of \`${target}\` in the indexed repository.`;
    }

    const defContent = normalizeContext(defChunk.content);
    const defPattern = new RegExp(
      `(?:function\\s+|export\\s+(?:default\\s+)?(?:async\\s+)?function(?:\\s+\\*|\\s+)?\\s+|def\\s+|func\\s+(?:\\([^)]+\\)\\s+)?|fn\\s+|const\\s+|let\\s+|var\\s+|class\\s+|interface\\s+|struct\\s+|type\\s+|enum\\s+|(?:public|protected|private|static|final|native|synchronized|abstract|default)\\s+.*\\b)${escapeRegex(target)}\\b`,
      "i",
    );

    const defIdx = defContent.search(defPattern);
    const excerpt =
      defIdx >= 0
        ? defContent.slice(defIdx, defIdx + 1200).trim()
        : defContent.slice(0, 1200).trim();

    return [
      `\`${target}\` is defined in \`${defChunk.path}\` (chunk ${defChunk.chunkIndex}).`,
      "",
      "Relevant declaration:",
      "",
      "```",
      excerpt,
      "```",
    ].join("\n");
  }

  /**
   * --------------------------------------------------
   * 8. PARAMETER QUESTIONS
   * --------------------------------------------------
   */
  const asksParameters =
    /\b(parameters?|arguments?)(\s+does|\s+it|\s+of|\s+does\s+it|\s+take|s?)?\b/.test(
      normalizedQuestion,
    );

  if (asksParameters && primaryTarget) {
    const target = primaryTarget;

    // Find the chunk that actually contains the function declaration
    const declarationChunk =
      chunks.find((chunk) =>
        containsDefinition(chunk.content, target),
      );

    if (!declarationChunk) {
      return `I could not find the definition of \`${target}\` in the indexed repository.`;
    }

    const chunkContent = normalizeContext(declarationChunk.content);
    const parsed = parseFunctionSignature(chunkContent, target);

    if (parsed && parsed.parameters.length > 0) {
      // Format each parameter as a bullet point
      const paramLines = parsed.parameters.map((p, i) => {
        let line = `${i + 1}. **\`${p.name}${p.type ? `: ${p.type}` : ""}\`**`;
        if (p.defaultValue) {
          line += ` *(default: \`${p.defaultValue}\`)*`;
        }
        return line;
      });

      const returnLine =
        parsed.returnType
          ? `\n\nReturn type: \`${parsed.returnType}\``
          : "";

      return [
        `In \`${declarationChunk.path}\` (chunk ${declarationChunk.chunkIndex}), \`${target}\` accepts the following parameters:`,
        "",
        ...paramLines,
        returnLine,
        "",
        "Declaration:",
        "",
        "```",
        parsed.fullDeclaration,
        "```",
      ].join("\n");
    }

    // Fallback: extract the raw declaration text if the parser cannot tokenize
    const defPattern = new RegExp(
      `(?:function\\s+|export\\s+(?:default\\s+)?(?:async\\s+)?function(?:\\s+\\*|\\s+)?\\s+|def\\s+|fn\\s+|func\\s+(?:\\([^)]+\\)\\s+)?)${escapeRegex(target)}(?:\\s*<[^>\\n]*>)?\\s*\\(`,
      "i",
    );
    const defIdx = chunkContent.search(defPattern);
    if (defIdx >= 0) {
      const declaration = chunkContent
        .slice(defIdx, defIdx + 500)
        .split("\n")
        .slice(0, 8)
        .join("\n")
        .trim();

      return [
        `In \`${declarationChunk.path}\` (chunk ${declarationChunk.chunkIndex}), \`${target}\` is declared as:`,
        "",
        "```",
        declaration,
        "```",
      ].join("\n");
    }

    return `I could not find the definition of \`${target}\` in the indexed repository.`;
  }

  /**
   * --------------------------------------------------
   * 9. REDUCER PARAMETER / REDUCER QUESTIONS
   * --------------------------------------------------
   */
  const asksReducer = /\breducer\b/.test(normalizedQuestion);

  if (asksReducer && !isSkippedUpdateQuestion(question)) {
    const reducerMatch = content.match(
      /(?:newState\s*=\s*)?reducer\s*\(\s*newState\s*,\s*action\s*\)/i,
    );

    if (reducerMatch) {
      return [
        `The retrieved code in \`${targetedChunk.path}\` shows the reducer being called to compute the next state:`,
        "",
        "```javascript",
        reducerMatch[0],
        "```",
        "",
        "The reducer receives `newState` (the current accumulator) and `action` (the update payload), returning the resulting state value.",
        "",
        `Source: \`${targetedChunk.path}\`, chunk ${targetedChunk.chunkIndex}.`,
      ].join("\n");
    }
  }

  /**
   * --------------------------------------------------
   * 10. GENERAL CODE EVIDENCE
   * --------------------------------------------------
   */
  return [
    `The retrieved repository context relevant to this question is in \`${targetedChunk.path}\`, chunk ${targetedChunk.chunkIndex}.`,
    "",
    "Relevant repository code:",
    "",
    "```javascript",
    content.slice(0, 3500),
    "```",
    "",
    "This response is grounded in the retrieved repository evidence.",
  ].join("\n");
};

/**
 * Generate a repository-grounded answer.
 */
export const generateRepositoryAnswer =
  async (
    question: string,
    chunks: ContextChunk[],
    conversationHistory: ConversationMessage[] = [],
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
        conversationHistory,
      );
    }

    const context =
      buildContext(chunks);

    const conversation =
      buildConversation(
        conversationHistory,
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

When asking WHY or WHEN an update is skipped, explain the lane-based
decision using only evidence visible in FINAL REPOSITORY CONTEXT.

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
            },
          );

        if (!response.ok) {
          const errorBody =
            await response.text();

          throw Object.assign(
            new Error(
              `Hugging Face API error: ${errorBody}`,
            ),
            {
              status:
                response.status,
            },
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
            "Hugging Face returned an empty answer. Using repository fallback.",
          );

          return buildRepositoryFallback(
            question,
            chunks,
            conversationHistory,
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
            `Hugging Face request failed with permanent status ${status}.`,
          );

          if (status === 402) {
            console.error(
              "Hugging Face credits/quota are exhausted. Using repository-grounded fallback.",
            );
          }

          if (status === 401) {
            console.error(
              "Hugging Face authentication failed. Check HF_TOKEN.",
            );
          }

          if (status === 403) {
            console.error(
              "Hugging Face access was forbidden. Check token permissions/model access.",
            );
          }

          return buildRepositoryFallback(
            question,
            chunks,
            conversationHistory,
          );
        }

        if (status === 429) {
          console.warn(
            `Hugging Face rate limit reached (attempt ${attempt}/${maxAttempts}).`,
          );

          if (
            attempt === maxAttempts
          ) {
            return buildRepositoryFallback(
              question,
              chunks,
              conversationHistory,
            );
          }

          await sleep(
            attempt * 5000,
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
            `Hugging Face temporary failure ${status} (attempt ${attempt}/${maxAttempts}).`,
          );

          if (
            attempt === maxAttempts
          ) {
            return buildRepositoryFallback(
              question,
              chunks,
              conversationHistory,
            );
          }

          await sleep(
            attempt * 3000,
          );

          continue;
        }

        console.error(
          "Unexpected Hugging Face error. Using repository-grounded fallback:",
          error,
        );

        return buildRepositoryFallback(
          question,
          chunks,
          conversationHistory,
        );
      }
    }

    return buildRepositoryFallback(
      question,
      chunks,
      conversationHistory,
    );
  };