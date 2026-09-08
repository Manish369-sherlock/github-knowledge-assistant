/**
 * Phase 4 Step 7 Verification Suite: Production Documentation & Deployment Runbooks
 */

import assert from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, "../..");

const passes = [];
const failures = [];

const test = async (name, fn) => {
  try {
    await fn();
    passes.push(name);
    console.log(`  ✓ PASS: ${name}`);
  } catch (err) {
    failures.push({ name, error: err });
    console.error(`  ✗ FAIL: ${name}`);
    console.error(`    ${err.message}`);
  }
};

console.log("\n==================================================");
console.log("PHASE 4 STEP 7: PRODUCTION DOCUMENTATION TESTS");
console.log("==================================================\n");

const readmePath = join(rootDir, "README.md");
const readmeContent = existsSync(readmePath)
  ? readFileSync(readmePath, "utf-8")
  : "";

// ----------------------------------------------------
// 1. Core Documentation Existence & Architecture
// ----------------------------------------------------
console.log("--- 1. Architecture & Overview ---");

await test("P4-DOC-1: README.md exists and contains system overview", () => {
  assert.ok(existsSync(readmePath), "README.md must exist in the root directory");
  assert.ok(readmeContent.length > 500, "README.md must contain substantial content");
  assert.ok(
    readmeContent.includes("GitHub Knowledge Assistant"),
    "README must include the project title"
  );
  assert.ok(
    readmeContent.includes("Architecture"),
    "README must include architecture section"
  );
});

await test("P4-DOC-2: README.md documents partitioned storage and binary packing", () => {
  assert.ok(
    readmeContent.includes("server/data/partitions"),
    "README must reference server/data/partitions directory"
  );
  assert.ok(
    readmeContent.includes("Float32"),
    "README must mention Float32 binary packing format"
  );
});

// ----------------------------------------------------
// 2. Docker Compose & Deployment Instructions
// ----------------------------------------------------
console.log("\n--- 2. Docker Compose & Deployment ---");

await test("P4-DOC-3: README.md documents Docker Compose quickstart", () => {
  assert.ok(
    readmeContent.includes("docker compose up"),
    "README must document 'docker compose up' command"
  );
  assert.ok(
    readmeContent.includes("http://localhost:3000"),
    "README must document frontend URL"
  );
  assert.ok(
    readmeContent.includes("http://localhost:4000"),
    "README must document backend API URL"
  );
});

await test("P4-DOC-4: README.md documents named volume persistence for vector data", () => {
  assert.ok(
    readmeContent.includes("server-data"),
    "README must document the server-data volume"
  );
  assert.ok(
    readmeContent.includes("/app/data"),
    "README must document /app/data mount point"
  );
});

// ----------------------------------------------------
// 3. Environment Variables Reference
// ----------------------------------------------------
console.log("\n--- 3. Environment Variables Reference ---");

await test("P4-DOC-5: README.md documents all server environment variables", () => {
  const requiredServerVars = ["NODE_ENV", "PORT", "CORS_ORIGIN", "GITHUB_TOKEN"];
  for (const v of requiredServerVars) {
    assert.ok(
      readmeContent.includes(v),
      `README must document server environment variable ${v}`
    );
  }
});

await test("P4-DOC-6: README.md documents frontend environment variable", () => {
  assert.ok(
    readmeContent.includes("NEXT_PUBLIC_API_URL"),
    "README must document NEXT_PUBLIC_API_URL"
  );
});

// ----------------------------------------------------
// 4. API Endpoints Reference
// ----------------------------------------------------
console.log("\n--- 4. API Endpoints Reference ---");

await test("P4-DOC-7: README.md documents health and readiness endpoints", () => {
  assert.ok(
    readmeContent.includes("/api/health"),
    "README must document /api/health endpoint"
  );
  assert.ok(
    readmeContent.includes("/api/ready"),
    "README must document /api/ready probe"
  );
});

await test("P4-DOC-8: README.md documents repository analyze and search endpoints", () => {
  assert.ok(
    readmeContent.includes("/api/repositories/analyze"),
    "README must document /api/repositories/analyze"
  );
  assert.ok(
    readmeContent.includes("/api/repositories/search"),
    "README must document /api/repositories/search"
  );
  assert.ok(
    readmeContent.includes("DELETE"),
    "README must document DELETE cache invalidation route"
  );
});

// ----------------------------------------------------
// 5. Testing & CI/CD Documentation
// ----------------------------------------------------
console.log("\n--- 5. Testing & CI/CD Documentation ---");

await test("P4-DOC-9: README.md documents test commands and test suites", () => {
  assert.ok(
    readmeContent.includes("npm test"),
    "README must document 'npm test' command"
  );
  assert.ok(
    readmeContent.includes("tests/run-all.mjs"),
    "README must document tests/run-all.mjs"
  );
  assert.ok(
    readmeContent.includes(".github/workflows/ci.yml"),
    "README must reference GitHub Actions CI workflow"
  );
});

// ----------------------------------------------------
// 6. Operational Runbook & Secret Protection
// ----------------------------------------------------
console.log("\n--- 6. Operational Runbook & Secret Protection ---");

await test("P4-DOC-10: README.md contains operational runbook for rate limiting and tokens", () => {
  assert.ok(
    readmeContent.includes("429") || readmeContent.includes("Rate Limiting"),
    "README must include troubleshooting for rate limits"
  );
  assert.ok(
    readmeContent.includes("Missing `GITHUB_TOKEN`") ||
      readmeContent.includes("GITHUB_TOKEN"),
    "README must describe token requirements and offline behavior"
  );
});

await test("P4-DOC-11: README.md contains zero real API tokens or secrets", () => {
  assert.ok(
    !readmeContent.includes("ghp_"),
    "README must not contain real GitHub personal access tokens"
  );
  assert.ok(
    !readmeContent.includes("github_pat_"),
    "README must not contain real GitHub fine-grained tokens"
  );
  assert.ok(
    !readmeContent.includes("BEGIN RSA PRIVATE KEY") &&
      !readmeContent.includes("BEGIN PRIVATE KEY"),
    "README must not contain private keys"
  );
});

// ----------------------------------------------------
// Summary
// ----------------------------------------------------
console.log("\n==================================================");
console.log(`STEP 7 TEST SUMMARY: ${passes.length} passed, ${failures.length} failed`);
console.log("==================================================\n");

if (failures.length > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
