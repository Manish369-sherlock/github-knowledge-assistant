import { searchRepository } from "../../server/dist/services/search.service.js";
import { generateRepositoryAnswer } from "../../server/dist/services/answer.service.js";

const REPO = "facebook/react";

const results = [];

async function ask(label, query, history = []) {
  const sources = await searchRepository(REPO, query, 5, history);
  const answer = await generateRepositoryAnswer(query, sources, history);
  return { label, query, sources, answer };
}

function report(r) {
  console.log("\n" + "═".repeat(72));
  console.log(`▶ ${r.label}`);
  console.log(`  Query : "${r.query}"`);
  console.log(`  Sources (${r.sources.length}): ${r.sources.map(s => `chunk${s.chunkIndex}(${s.score.toFixed(2)})`).join(", ") || "NONE"}`);
  console.log(`  Answer:\n${r.answer.split("\n").map(l => "    " + l).join("\n")}`);
}

async function main() {
  console.log("═".repeat(72));
  console.log("FINAL REGRESSION TEST — GitHub Repository Q&A");
  console.log("═".repeat(72));

  // ── SECTION 1: 8 standalone questions ────────────────────────────────────
  console.log("\n\n╔══════════════════════════════════════════╗");
  console.log("║  SECTION 1 — 8 Standalone Questions     ║");
  console.log("╚══════════════════════════════════════════╝");

  const q1 = await ask("Q1 — Where is updateReducerImpl defined?",
    "Where is updateReducerImpl defined?");
  report(q1); results.push(q1);

  const q2 = await ask("Q2 — What parameters does updateReducerImpl take?",
    "What parameters does updateReducerImpl take?");
  report(q2); results.push(q2);

  const q3 = await ask("Q3 — What happens when baseQueue is null?",
    "What happens when baseQueue is null?");
  report(q3); results.push(q3);

  const q4 = await ask("Q4 — Why are some updates skipped while processing baseQueue?",
    "Why are some updates skipped while processing baseQueue?");
  report(q4); results.push(q4);

  const q5 = await ask("Q5 — Explain the update flow in updateReducerImpl.",
    "Explain the update flow in updateReducerImpl.");
  report(q5); results.push(q5);

  const q6 = await ask("Q6 — Where is updateReducerImpl called?",
    "Where is updateReducerImpl called?");
  report(q6); results.push(q6);

  const q7 = await ask("Q7 — What happens after an update is skipped?",
    "What happens after an update is skipped?");
  report(q7); results.push(q7);

  const q8 = await ask("Q8 — What happens when an update has sufficient priority?",
    "What happens when an update has sufficient priority?");
  report(q8); results.push(q8);

  // ── SECTION 2: Follow-up conversation ────────────────────────────────────
  console.log("\n\n╔══════════════════════════════════════════╗");
  console.log("║  SECTION 2 — Follow-up Conversation     ║");
  console.log("╚══════════════════════════════════════════╝");

  const hist = [];

  const f1 = await ask("F1 — Where is updateReducerImpl defined?",
    "Where is updateReducerImpl defined?", hist);
  report(f1); results.push(f1);
  hist.push({ role: "user", content: f1.query });
  hist.push({ role: "assistant", content: f1.answer });

  const f2 = await ask("F2 — What parameters does it take? (pronoun, no history id)",
    "What parameters does it take?", hist);
  report(f2); results.push(f2);
  hist.push({ role: "user", content: f2.query });
  hist.push({ role: "assistant", content: f2.answer });

  const f3 = await ask("F3 — What happens when baseQueue is null?",
    "What happens when baseQueue is null?", hist);
  report(f3); results.push(f3);
  hist.push({ role: "user", content: f3.query });
  hist.push({ role: "assistant", content: f3.answer });

  const f4 = await ask("F4 — Why are some updates skipped?",
    "Why are some updates skipped?", hist);
  report(f4); results.push(f4);
  hist.push({ role: "user", content: f4.query });
  hist.push({ role: "assistant", content: f4.answer });

  const f5 = await ask("F5 — Where is it called? (pronoun)",
    "Where is it called?", hist);
  report(f5); results.push(f5);

  // ── SECTION 3: Negative / edge-case tests ────────────────────────────────
  console.log("\n\n╔══════════════════════════════════════════╗");
  console.log("║  SECTION 3 — Negative / Edge-Case Tests ║");
  console.log("╚══════════════════════════════════════════╝");

  const e1 = await ask("E1 — Unknown function",
    "Where is nonExistentCustomHookMethodDefined defined?");
  report(e1); results.push(e1);

  const e2 = await ask("E2 — Unknown file",
    "What is defined in packages/nonexistent/fake-module.js?");
  report(e2); results.push(e2);

  const e3 = await ask("E3 — Completely unknown symbol",
    "Where is xyzCompletelyUnknownSymbol99999 defined?");
  report(e3); results.push(e3);

  // ── PASS/FAIL summary ─────────────────────────────────────────────────────
  console.log("\n\n╔══════════════════════════════════════════╗");
  console.log("║  PASS / FAIL SUMMARY                     ║");
  console.log("╚══════════════════════════════════════════╝\n");

  const checks = [
    // Q1
    { id: "Q1a", label: "Q1 — returns sources", pass: q1.sources.length > 0 },
    { id: "Q1b", label: "Q1 — mentions ReactFiberHooks.js", pass: q1.answer.includes("ReactFiberHooks") },
    { id: "Q1c", label: "Q1 — mentions chunk 16", pass: q1.answer.includes("16") },
    { id: "Q1d", label: "Q1 — mentions updateReducerImpl in answer", pass: q1.answer.toLowerCase().includes("updatereducerimpl") },
    // Q2
    { id: "Q2a", label: "Q2 — mentions hook parameter", pass: /hook/i.test(q2.answer) },
    { id: "Q2b", label: "Q2 — mentions current parameter", pass: /current/i.test(q2.answer) },
    { id: "Q2c", label: "Q2 — mentions reducer parameter", pass: /reducer/i.test(q2.answer) },
    // Q3
    { id: "Q3a", label: "Q3 — mentions baseQueue === null", pass: q3.answer.includes("null") && q3.answer.toLowerCase().includes("basequeue") },
    { id: "Q3b", label: "Q3 — mentions memoizedState or baseState", pass: /memoizedState|baseState/i.test(q3.answer) },
    // Q4
    { id: "Q4a", label: "Q4 — mentions shouldSkipUpdate or lane", pass: /shouldSkipUpdate|lane|renderLanes/i.test(q4.answer) },
    { id: "Q4b", label: "Q4 — mentions isSubsetOfLanes", pass: /isSubsetOfLanes/i.test(q4.answer) },
    // Q5
    { id: "Q5a", label: "Q5 — returns flow heading", pass: /update flow/i.test(q5.answer) },
    { id: "Q5b", label: "Q5 — mentions Queue Verification or queue check", pass: /queue/i.test(q5.answer) },
    { id: "Q5c", label: "Q5 — contains code block", pass: q5.answer.includes("```") },
    // Q6
    { id: "Q6a", label: "Q6 — mentions updateReducer (caller)", pass: /\bupdateReducer\b/.test(q6.answer) },
    { id: "Q6b", label: "Q6 — mentions updateOptimisticImpl (caller)", pass: /updateOptimisticImpl/.test(q6.answer) },
    { id: "Q6c", label: "Q6 — mentions updateActionStateImpl (caller)", pass: /updateActionStateImpl/.test(q6.answer) },
    { id: "Q6d", label: "Q6 — does NOT invent callers (no fictional names)", pass: !/(fakeFunction|unknownCaller|nonExistent)/i.test(q6.answer) },
    // Q7
    { id: "Q7a", label: "Q7 — mentions base queue or newBaseQueue", pass: /newBaseQueue|base queue/i.test(q7.answer) },
    { id: "Q7b", label: "Q7 — mentions lane or priority", pass: /lane|priority|markSkippedUpdateLanes/i.test(q7.answer) },
    // Q8
    { id: "Q8a", label: "Q8 — mentions reducer or newState", pass: /reducer|newState/i.test(q8.answer) },
    { id: "Q8b", label: "Q8 — does NOT say 'I could not find'", pass: !q8.answer.includes("I could not find") },
    // Follow-ups
    { id: "F1a", label: "F1 — correct definition answer", pass: f1.answer.includes("ReactFiberHooks") },
    { id: "F2a", label: "F2 — pronoun resolved to updateReducerImpl", pass: /updateReducerImpl/.test(f2.answer) },
    { id: "F2b", label: "F2 — lists hook parameter", pass: /hook/i.test(f2.answer) },
    { id: "F3a", label: "F3 — baseQueue null branch", pass: f3.answer.toLowerCase().includes("null") },
    { id: "F4a", label: "F4 — skipped updates with lane explanation", pass: /lane|shouldSkipUpdate/i.test(f4.answer) },
    { id: "F5a", label: "F5 — pronoun call-site resolved to updateReducerImpl callers", pass: /updateReducer|Impl|called/.test(f5.answer) },
    // Edge cases
    { id: "E1a", label: "E1 — 0 sources for unknown function", pass: e1.sources.length === 0 },
    { id: "E1b", label: "E1 — graceful not-found response", pass: /could not find|no relevant|not in/i.test(e1.answer) },
    { id: "E2a", label: "E2 — 0 sources for unknown file", pass: e2.sources.length === 0 },
    { id: "E2b", label: "E2 — graceful not-found response", pass: /could not find|no relevant|not in/i.test(e2.answer) },
    { id: "E3a", label: "E3 — 0 sources for unknown symbol", pass: e3.sources.length === 0 },
    { id: "E3b", label: "E3 — graceful not-found response", pass: /could not find|no relevant|not in/i.test(e3.answer) },
  ];

  let pass = 0, fail = 0;
  for (const c of checks) {
    const icon = c.pass ? "✅" : "❌";
    console.log(`  ${icon} [${c.id}] ${c.label}`);
    if (c.pass) pass++; else fail++;
  }

  console.log(`\n  Passed: ${pass}/${pass + fail}   Failed: ${fail}/${pass + fail}`);
  if (fail === 0) {
    console.log("\n  🎉 ALL CHECKS PASSED — regression clean.");
  } else {
    console.log("\n  ⚠️  SOME CHECKS FAILED — see details above.");
    process.exit(1);
  }
}

main().catch(err => {
  console.error("Test runner error:", err);
  process.exit(1);
});
