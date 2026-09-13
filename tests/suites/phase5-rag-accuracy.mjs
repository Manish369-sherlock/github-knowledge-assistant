import { searchRepository } from "../../server/dist/services/search.service.js";
import { generateRepositoryAnswer } from "../../server/dist/services/answer.service.js";

const REPO = "facebook/react";

let passed = 0;
let failed = 0;

function assert(condition, message, id) {
  if (condition) {
    console.log(`  PASS [${id}] ${message}`);
    passed++;
  } else {
    console.error(`  FAIL [${id}] ${message}`);
    failed++;
  }
}

async function ask(query, limit = 5, history = []) {
  const sources = await searchRepository(REPO, query, limit, history);
  const answer = await generateRepositoryAnswer(query, sources, history);
  return { query, sources, answer };
}

async function main() {
  console.log("==================================================");
  console.log("PHASE 5 â€” RAG RETRIEVAL ACCURACY & CODE INTELLIGENCE");
  console.log("==================================================");

  // --------------------------------------------------
  // 1. Definition Retrieval & Grounding
  // --------------------------------------------------
  console.log("\n--- 1. Definition Retrieval & Grounding ---");

  const defQuery = "Where is useState defined, and what does it do?";
  const defResult = await ask(defQuery);

  assert(
    defResult.sources.length > 0,
    "useState definition query returns sources",
    "P5-DEF-1",
  );

  const topSource = defResult.sources[0];
  assert(
    topSource && topSource.path === "packages/react/src/ReactHooks.js",
    `Top source is packages/react/src/ReactHooks.js (got: ${topSource?.path})`,
    "P5-DEF-2",
  );

  assert(
    topSource && topSource.isPrimary === true,
    "Top definition source is marked as primary",
    "P5-DEF-3",
  );

  assert(
    defResult.answer.includes("ReactHooks.js"),
    "Answer identifies ReactHooks.js as definition location",
    "P5-DEF-4",
  );

  assert(
    defResult.answer.includes("export function useState"),
    "Answer contains the genuine export function useState declaration",
    "P5-DEF-5",
  );

  assert(
    !defResult.sources.some((s) => s.path.includes("devtools-shell")),
    "Excluded shell/index.js call sites from definition results",
    "P5-DEF-6",
  );

  // --------------------------------------------------
  // 2. Parameter Extraction & Generic Type Preservation
  // --------------------------------------------------
  console.log("\n--- 2. Parameter Extraction & Generic Type Preservation ---");

  const paramQuery = "What parameters does useState accept?";
  const paramResult = await ask(paramQuery);

  assert(
    paramResult.sources.length > 0,
    "Parameter query returns sources",
    "P5-PAR-1",
  );

  assert(
    /initialState\s*:\s*\(\(\)\s*=>\s*S\)\s*\|\s*S/i.test(paramResult.answer) ||
      paramResult.answer.includes("initialState"),
    "Extracts initialState parameter accurately",
    "P5-PAR-2",
  );

  assert(
    paramResult.answer.includes("BasicStateAction") ||
      paramResult.answer.includes("[S, Dispatch"),
    "Preserves generic return type [S, Dispatch<BasicStateAction<S>>]",
    "P5-PAR-3",
  );

  assert(
    paramResult.answer.includes("export function useState"),
    "Includes accurate declaration block in parameter response",
    "P5-PAR-4",
  );

  // Parameter negative test: unknown function
  const unknownParamResult = await ask("What parameters does completelyFakeFunction9999 accept?");
  assert(
    unknownParamResult.sources.length === 0,
    "Unknown function parameter query returns 0 sources",
    "P5-PAR-5",
  );
  assert(
    unknownParamResult.answer.includes("could not find") ||
      unknownParamResult.answer.includes("not found"),
    "Unknown function parameter query returns honest not-found answer",
    "P5-PAR-6",
  );

  // --------------------------------------------------
  // 3. Call-Site Retrieval & Caller Extraction
  // --------------------------------------------------
  console.log("\n--- 3. Call-Site Retrieval & Caller Extraction ---");

  const callerQuery = "Where is updateReducerImpl called?";
  const callerResult = await ask(callerQuery);

  assert(
    callerResult.sources.length > 0,
    "Call-site query returns sources",
    "P5-CAL-1",
  );

  assert(
    callerResult.answer.includes("updateReducer"),
    "Extracts updateReducer caller",
    "P5-CAL-2",
  );

  assert(
    callerResult.answer.includes("updateOptimisticImpl"),
    "Extracts updateOptimisticImpl caller",
    "P5-CAL-3",
  );

  assert(
    callerResult.answer.includes("updateActionStateImpl"),
    "Extracts updateActionStateImpl caller",
    "P5-CAL-4",
  );

  assert(
    !/(fakeCaller|unknownMethod|nonExistent)/i.test(callerResult.answer),
    "Does not fabricate non-existent callers",
    "P5-CAL-5",
  );

  // --------------------------------------------------
  // 4. Update Flow Explanation Grounding
  // --------------------------------------------------
  console.log("\n--- 4. Update Flow Explanation Grounding ---");

  const flowQuery = "Explain the flow of updateReducerImpl.";
  const flowResult = await ask(flowQuery);

  assert(
    /update flow/i.test(flowResult.answer),
    "Flow response includes structured flow heading",
    "P5-FLO-1",
  );

  assert(
    /queue/i.test(flowResult.answer),
    "Flow response covers queue verification",
    "P5-FLO-2",
  );

  assert(
    flowResult.answer.includes("```"),
    "Flow response includes grounded code block",
    "P5-FLO-3",
  );

  assert(
    flowResult.answer.includes("ReactFiberHooks.js"),
    "Flow response cites source file ReactFiberHooks.js",
    "P5-FLO-4",
  );

  // --------------------------------------------------
  // 5. Negative & Unknown Symbol Grounding
  // --------------------------------------------------
  console.log("\n--- 5. Negative & Unknown Symbol Grounding ---");

  const unknownSymbol = "xyzCompletelyUnknownSymbol99999";
  const unknownResult = await ask(`Where is ${unknownSymbol} defined?`);

  assert(
    unknownResult.sources.length === 0,
    "Completely unknown symbol returns 0 sources",
    "P5-UNK-1",
  );

  assert(
    unknownResult.answer.includes("could not find") ||
      unknownResult.answer.includes("not found"),
    "Graceful not-found message returned for unknown symbol",
    "P5-UNK-2",
  );

  assert(
    !unknownResult.answer.includes("undefined") &&
      !unknownResult.answer.includes("null") &&
      !unknownResult.answer.includes("chunk"),
    "Does not leak raw internals or chunk metadata in not-found answer",
    "P5-UNK-3",
  );

  // --------------------------------------------------
  // 6. True Cosine Similarity & Score Separation
  // --------------------------------------------------
  console.log("\n--- 6. True Cosine Similarity & Score Separation ---");

  const scoredResult = await ask("Where is updateReducerImpl defined?");
  const primarySource = scoredResult.sources[0];

  assert(
    typeof primarySource.similarity === "number",
    "Source document exposes numeric similarity property",
    "P5-SCO-1",
  );

  assert(
    primarySource.similarity >= -1.0 && primarySource.similarity <= 1.0,
    `True cosine similarity is strictly bounded in [-1, 1] (got: ${primarySource.similarity})`,
    "P5-SCO-2",
  );

  assert(
    primarySource.score > primarySource.similarity,
    `Composite relevance score (${primarySource.score.toFixed(2)}) reflects intent & evidence boost over similarity (${primarySource.similarity.toFixed(2)})`,
    "P5-SCO-3",
  );

  // --------------------------------------------------
  // Summary
  // --------------------------------------------------
  console.log("\n==================================================");
  console.log(`PHASE 5 TESTS: Passed: ${passed} | Failed: ${failed}`);
  console.log("==================================================");

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Phase 5 test execution failed:", err);
  process.exit(1);
});

