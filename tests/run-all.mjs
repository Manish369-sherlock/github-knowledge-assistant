#!/usr/bin/env node

/**
 * Master Test Orchestrator for GitHub Knowledge Assistant
 * Runs all validation and regression suites across Phases 1 through 4.
 */

import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

const suites = [
  { name: "Phase 5: RAG Accuracy & Code Intelligence", file: "suites/phase5-rag-accuracy.mjs" },
  { name: "Phase 4 Step 1: Security & Hardening", file: "suites/phase4-step1-security.mjs" },
  { name: "Phase 4 Step 2: Environment Configuration", file: "suites/phase4-step2-env.mjs" },
  { name: "Phase 4 Step 3: Frontend Readiness", file: "suites/phase4-step3-frontend.mjs" },
  { name: "Phase 4 Step 4: API Health & Readiness", file: "suites/phase4-step4-api.mjs" },
  { name: "Phase 4 Step 6: Packaging & Docker", file: "suites/phase4-step6-docker.mjs" },
  { name: "Phase 4 Step 7: Documentation & Runbooks", file: "suites/phase4-step7-docs.mjs" },
  { name: "Phase 4 Step 8: Final System Audit", file: "suites/phase4-step8-audit.mjs" },
  { name: "Phase 3: Partitioned Storage & Concurrency", file: "suites/phase3-storage.mjs" },
  { name: "Phase 2: Ingestion, Chunking & Tokenizer", file: "suites/phase2-ingestion.mjs" },
  { name: "Phase 1: Multi-Turn Subject Switching", file: "suites/subject-switching.mjs" },
  { name: "Phase 1: Cross-Language Generalization", file: "suites/cross-language.mjs" },
  { name: "Phase 1: React Grounded QA Regression", file: "suites/regression.mjs" },
];

console.log("╔══════════════════════════════════════════════════════════════════════╗");
console.log("║     GITHUB KNOWLEDGE ASSISTANT — UNIFIED AUTOMATED TEST SUITE        ║");
console.log("╚══════════════════════════════════════════════════════════════════════╝\n");

const runSuite = (suite) => {
  return new Promise((resolve) => {
    const startTime = Date.now();
    const suitePath = join(__dirname, suite.file);

    console.log(`\n▶ Running: ${suite.name}`);
    console.log(`  File: tests/${suite.file}`);
    console.log("─".repeat(70));

    const child = spawn(process.execPath, [suitePath], {
      cwd: join(__dirname, ".."),
      env: {
        ...process.env,
        NODE_ENV: "test",
      },
      stdio: "inherit",
    });

    child.on("close", (code) => {
      const duration = ((Date.now() - startTime) / 1000).toFixed(2);
      resolve({
        name: suite.name,
        code,
        duration,
        passed: code === 0,
      });
    });

    child.on("error", (err) => {
      console.error(`Execution error in ${suite.name}:`, err);
      resolve({
        name: suite.name,
        code: 1,
        duration: 0,
        passed: false,
      });
    });
  });
};

const main = async () => {
  const globalStart = Date.now();
  const results = [];

  for (const suite of suites) {
    const res = await runSuite(suite);
    results.push(res);
    if (!res.passed) {
      console.error(`\n❌ Suite failed: ${suite.name}`);
    }
  }

  const totalDuration = ((Date.now() - globalStart) / 1000).toFixed(2);

  console.log("\n" + "═".repeat(70));
  console.log("TEST RUNNER SUMMARY");
  console.log("═".repeat(70));

  let allPassed = true;
  for (const r of results) {
    const status = r.passed ? "✅ PASS" : "❌ FAIL";
    console.log(`  ${status}  [${r.duration}s]  ${r.name}`);
    if (!r.passed) allPassed = false;
  }

  console.log("─".repeat(70));
  console.log(`Total Duration: ${totalDuration}s`);

  if (allPassed) {
    console.log("\n🎉 ALL TEST SUITES PASSED SUCCESSFULLY!\n");
    process.exit(0);
  } else {
    console.error("\n❌ ONE OR MORE TEST SUITES FAILED.\n");
    process.exit(1);
  }
};

main();
