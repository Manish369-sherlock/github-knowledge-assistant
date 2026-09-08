import { searchRepository } from "../../server/dist/services/search.service.js";
import { generateRepositoryAnswer } from "../../server/dist/services/answer.service.js";

const REPO = "facebook/react";

async function ask(query, history = []) {
  const sources = await searchRepository(REPO, query, 5, history);
  const answer = await generateRepositoryAnswer(query, sources, history);
  return { query, sources, answer };
}

async function runThread(title, steps) {
  console.log("\n" + "═".repeat(72));
  console.log(`THREAD: ${title}`);
  console.log("═".repeat(72));

  const history = [];
  const results = [];

  for (let i = 0; i < steps.length; i++) {
    const q = steps[i];
    console.log(`\n--- Step ${i + 1}: "${q}" ---`);
    const r = await ask(q, history);
    console.log(`Sources (${r.sources.length}): ${r.sources.map(s => `chunk${s.chunkIndex}`).join(", ") || "NONE"}`);
    console.log(`Answer:\n${r.answer}`);
    
    results.push(r);
    history.push({ role: "user", content: r.query });
    history.push({ role: "assistant", content: r.answer });
  }

  return results;
}

async function main() {
  console.log("STARTING SUBJECT-SWITCHING REGRESSION TESTS...\n");

  // Test 1
  const t1 = await runThread("Test 1: Subject Switching (updateReducerImpl -> rerenderReducer)", [
    "Where is updateReducerImpl defined?",
    "Where is rerenderReducer defined?",
    "Where is it called?"
  ]);

  // Test 2
  const t2 = await runThread("Test 2: Subject Switching via 'What about' (updateReducerImpl -> rerenderReducer)", [
    "What parameters does updateReducerImpl take?",
    "What about rerenderReducer?",
    "Where is it called?"
  ]);

  // Test 3
  const t3 = await runThread("Test 3: Non-Callable Sub-Property (updateReducerImpl -> baseQueue)", [
    "Where is updateReducerImpl defined?",
    "What happens when baseQueue is null?",
    "Where is it called?"
  ]);

  console.log("\n" + "═".repeat(72));
  console.log("SUMMARY OF SUBJECT-SWITCHING CHECKS");
  console.log("═".repeat(72));

  const t1_final = t1[2].answer;
  const t1_pass = /rerenderReducer/i.test(t1_final) && !/updateReducerImpl/i.test(t1_final);
  console.log(`Test 1 Final Step Target: ${t1_pass ? "✅ PASS (rerenderReducer)" : "❌ FAIL: " + t1_final.slice(0, 100)}`);

  const t2_final = t2[2].answer;
  const t2_pass = /rerenderReducer/i.test(t2_final) && !/updateReducerImpl/i.test(t2_final);
  console.log(`Test 2 Final Step Target: ${t2_pass ? "✅ PASS (rerenderReducer)" : "❌ FAIL: " + t2_final.slice(0, 100)}`);

  const t3_final = t3[2].answer;
  const t3_pass = /updateReducerImpl/i.test(t3_final) && !/baseQueue/i.test(t3_final);
  console.log(`Test 3 Final Step Target: ${t3_pass ? "✅ PASS (updateReducerImpl)" : "❌ FAIL: " + t3_final.slice(0, 100)}`);

  if (!t1_pass || !t2_pass || !t3_pass) {
    process.exit(1);
  }
}

main().catch(err => {
  console.error("Test error:", err);
  process.exit(1);
});
