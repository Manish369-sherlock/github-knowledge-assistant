/**
 * Phase 4 Step 2 Verification Suite: Environment Configuration, Token Handling & Git Protection
 */

process.env.NODE_ENV = "test";

import assert from "node:assert";
import http from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = join(dirname(fileURLToPath(import.meta.url)), "../..");

import {
  config,
  requireGithubToken,
} from "../../server/dist/config/env.js";
import { app } from "../../server/dist/server.js";
import { getRepository } from "../../server/dist/services/github.service.js";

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
console.log("PHASE 4 STEP 2: ENVIRONMENT CONFIGURATION TESTS");
console.log("==================================================\n");

// ----------------------------------------------------
// 1. Token Requirement & Non-Crashing Startup
// ----------------------------------------------------
console.log("--- 1. Token Handling & Startup ---");

await test("P4-ENV-1: Server config object initializes with clean defaults", () => {
  assert.ok(["development", "production", "test"].includes(config.nodeEnv));
  assert.strictEqual(typeof config.port, "number");
  assert.ok(config.port > 0);
  assert.strictEqual(typeof config.corsOrigin, "string");
});

await test("P4-ENV-2: requireGithubToken throws informative error when token is absent", () => {
  const originalToken = config.githubToken;
  try {
    config.githubToken = undefined;
    assert.throws(
      () => requireGithubToken(),
      /GitHub operations require a valid GITHUB_TOKEN/
    );
  } finally {
    config.githubToken = originalToken;
  }
});

await test("P4-ENV-3: Health endpoint succeeds even when GITHUB_TOKEN is unset", async () => {
  const originalToken = config.githubToken;
  config.githubToken = undefined;

  try {
    const res = await new Promise((resolve, reject) => {
      const server = http.createServer(app);
      server.listen(0, "127.0.0.1", () => {
        const port = server.address().port;
        http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
          let data = "";
          res.on("data", (c) => (data += c));
          res.on("end", () => {
            server.close(() => resolve({ status: res.statusCode, data: JSON.parse(data) }));
          });
        }).on("error", reject);
      });
    });

    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.status, "healthy");
  } finally {
    config.githubToken = originalToken;
  }
});

await test("P4-ENV-4: GitHub API calls fail gracefully with clear error when token is missing", async () => {
  const originalToken = config.githubToken;
  config.githubToken = undefined;

  try {
    await assert.rejects(
      async () => getRepository("facebook", "react"),
      /GitHub operations require a valid GITHUB_TOKEN/
    );
  } finally {
    config.githubToken = originalToken;
  }
});

// ----------------------------------------------------
// 2. Frontend Configuration & No Hardcoding
// ----------------------------------------------------
console.log("\n--- 2. Frontend & Template Configuration ---");

await test("P4-ENV-5: Frontend page.tsx uses process.env.NEXT_PUBLIC_API_URL", () => {
  const pageContent = readFileSync(join(rootDir, "web/app/page.tsx"), "utf-8");
  assert.ok(
    pageContent.includes("process.env.NEXT_PUBLIC_API_URL"),
    "web/app/page.tsx must reference process.env.NEXT_PUBLIC_API_URL"
  );
});

await test("P4-ENV-6: .env.example files exist and contain zero real secrets", () => {
  const rootEnvEx = join(rootDir, ".env.example");
  const serverEnvEx = join(rootDir, "server/.env.example");
  const webEnvEx = join(rootDir, "web/.env.example");

  assert.ok(existsSync(rootEnvEx), "Root .env.example must exist");
  assert.ok(existsSync(serverEnvEx), "Server .env.example must exist");
  assert.ok(existsSync(webEnvEx), "Web .env.example must exist");

  const rootText = readFileSync(rootEnvEx, "utf-8");
  const serverText = readFileSync(serverEnvEx, "utf-8");
  const webText = readFileSync(webEnvEx, "utf-8");

  assert.ok(rootText.includes("your_github_token_here"));
  assert.ok(serverText.includes("your_github_token_here"));
  assert.ok(!rootText.includes("ghp_") && !rootText.includes("github_pat_"));
  assert.ok(!serverText.includes("ghp_") && !serverText.includes("github_pat_"));
  assert.ok(webText.includes("NEXT_PUBLIC_API_URL"));
});

// ----------------------------------------------------
// 3. Git Protection (.gitignore)
// ----------------------------------------------------
console.log("\n--- 3. Git Secret Protection ---");

await test("P4-ENV-7: .gitignore protects environment files and build outputs", () => {
  const gitignorePath = join(rootDir, ".gitignore");
  assert.ok(existsSync(gitignorePath), ".gitignore must exist in project root");

  const gitignoreContent = readFileSync(gitignorePath, "utf-8");
  assert.ok(gitignoreContent.includes(".env"), "Must ignore .env");
  assert.ok(gitignoreContent.includes(".env.local"), "Must ignore .env.local");
  assert.ok(gitignoreContent.includes("node_modules/"), "Must ignore node_modules");
  assert.ok(gitignoreContent.includes(".next/"), "Must ignore .next build output");
  assert.ok(gitignoreContent.includes("dist/"), "Must ignore dist output");
});

// ----------------------------------------------------
// Summary
// ----------------------------------------------------
console.log("\n==================================================");
console.log(`STEP 2 TEST SUMMARY: ${passes.length} passed, ${failures.length} failed`);
console.log("==================================================\n");

if (failures.length > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
