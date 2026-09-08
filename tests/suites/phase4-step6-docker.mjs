/**
 * Phase 4 Step 6 Verification Suite: Production Packaging & Dockerization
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
console.log("PHASE 4 STEP 6: PRODUCTION PACKAGING & DOCKER TESTS");
console.log("==================================================\n");

// ----------------------------------------------------
// 1. Server Dockerfile & Security Configuration
// ----------------------------------------------------
console.log("--- 1. Server Dockerfile & Security Configuration ---");

const serverDockerPath = join(rootDir, "server/Dockerfile");
const serverDockerContent = existsSync(serverDockerPath)
  ? readFileSync(serverDockerPath, "utf-8")
  : "";

await test("P4-DCK-1: Server Dockerfile exists and uses multi-stage builds", () => {
  assert.ok(existsSync(serverDockerPath), "server/Dockerfile must exist");
  assert.ok(
    /AS\s+builder/i.test(serverDockerContent),
    "Server Dockerfile must have a builder stage"
  );
  assert.ok(
    /AS\s+runner/i.test(serverDockerContent),
    "Server Dockerfile must have a runner stage"
  );
});

await test("P4-DCK-2: Server Dockerfile uses node:20-bookworm-slim for glibc compatibility", () => {
  assert.ok(
    serverDockerContent.includes("node:20-bookworm-slim"),
    "Server Dockerfile must use node:20-bookworm-slim for ML native glibc support"
  );
});

await test("P4-DCK-3: Server Dockerfile drops privileges to non-root USER node", () => {
  assert.ok(
    /USER\s+node\b/.test(serverDockerContent),
    "Server Dockerfile must switch to non-root user 'node'"
  );
});

await test("P4-DCK-4: Server Dockerfile defines a persistent VOLUME for vector storage", () => {
  assert.ok(
    serverDockerContent.includes('VOLUME ["/app/data"]') ||
      serverDockerContent.includes("VOLUME /app/data"),
    "Server Dockerfile must declare /app/data volume"
  );
});

await test("P4-DCK-5: Server Dockerfile defines a native HEALTHCHECK probe", () => {
  assert.ok(
    serverDockerContent.includes("HEALTHCHECK"),
    "Server Dockerfile must define HEALTHCHECK instruction"
  );
  assert.ok(
    serverDockerContent.includes("/api/health"),
    "Server HEALTHCHECK must probe /api/health"
  );
});

await test("P4-DCK-6: Server Dockerfile exposes port 4000", () => {
  assert.ok(
    /EXPOSE\s+4000\b/.test(serverDockerContent),
    "Server Dockerfile must expose port 4000"
  );
});

// ----------------------------------------------------
// 2. Web Dockerfile & Standalone Optimization
// ----------------------------------------------------
console.log("\n--- 2. Web Dockerfile & Standalone Optimization ---");

const webDockerPath = join(rootDir, "web/Dockerfile");
const webDockerContent = existsSync(webDockerPath)
  ? readFileSync(webDockerPath, "utf-8")
  : "";

await test("P4-DCK-7: Web Dockerfile exists and uses multi-stage builds", () => {
  assert.ok(existsSync(webDockerPath), "web/Dockerfile must exist");
  assert.ok(
    /AS\s+deps/i.test(webDockerContent) || /AS\s+builder/i.test(webDockerContent),
    "Web Dockerfile must use multi-stage architecture"
  );
  assert.ok(
    /AS\s+runner/i.test(webDockerContent),
    "Web Dockerfile must have a runner stage"
  );
});

await test("P4-DCK-8: Web Dockerfile runs as non-root user nextjs", () => {
  assert.ok(
    /USER\s+nextjs\b/.test(webDockerContent),
    "Web Dockerfile must switch to non-root user 'nextjs'"
  );
});

await test("P4-DCK-9: Web Dockerfile leverages .next/standalone output", () => {
  assert.ok(
    webDockerContent.includes(".next/standalone"),
    "Web Dockerfile must copy from .next/standalone"
  );
  assert.ok(
    webDockerContent.includes(".next/static"),
    "Web Dockerfile must copy static files"
  );
});

await test("P4-DCK-10: Web Dockerfile defines a frontend HEALTHCHECK probe", () => {
  assert.ok(
    webDockerContent.includes("HEALTHCHECK"),
    "Web Dockerfile must define HEALTHCHECK instruction"
  );
  assert.ok(
    webDockerContent.includes("3000"),
    "Web HEALTHCHECK must probe port 3000"
  );
});

await test("P4-DCK-11: Web Dockerfile exposes port 3000", () => {
  assert.ok(
    /EXPOSE\s+3000\b/.test(webDockerContent),
    "Web Dockerfile must expose port 3000"
  );
});

await test("P4-DCK-12: next.config.ts includes output: 'standalone'", () => {
  const nextConfigPath = join(rootDir, "web/next.config.ts");
  assert.ok(existsSync(nextConfigPath), "web/next.config.ts must exist");
  const nextConfigContent = readFileSync(nextConfigPath, "utf-8");
  assert.ok(
    nextConfigContent.includes('output: "standalone"') ||
      nextConfigContent.includes("output: 'standalone'"),
    "next.config.ts must enable standalone output mode"
  );
});

// ----------------------------------------------------
// 3. Docker Compose Orchestration & Networking
// ----------------------------------------------------
console.log("\n--- 3. Docker Compose Orchestration & Networking ---");

const composePath = join(rootDir, "docker-compose.yml");
const composeContent = existsSync(composePath)
  ? readFileSync(composePath, "utf-8")
  : "";

await test("P4-DCK-13: docker-compose.yml exists and defines server and web services", () => {
  assert.ok(existsSync(composePath), "docker-compose.yml must exist");
  assert.ok(
    composeContent.includes("server:"),
    "docker-compose.yml must define server service"
  );
  assert.ok(
    composeContent.includes("web:"),
    "docker-compose.yml must define web service"
  );
});

await test("P4-DCK-14: Compose specifies named persistent volume server-data mapped to /app/data", () => {
  assert.ok(
    composeContent.includes("server-data:/app/data"),
    "Compose must mount server-data volume to /app/data"
  );
  assert.ok(
    composeContent.includes("server-data:"),
    "Compose must define named volume server-data"
  );
});

await test("P4-DCK-15: Compose defines isolated bridge network app-network", () => {
  assert.ok(
    composeContent.includes("app-network"),
    "Compose must assign services to app-network"
  );
  assert.ok(
    composeContent.includes("driver: bridge"),
    "Compose must define bridge network driver"
  );
});

await test("P4-DCK-16: Compose defines web service dependency on healthy server", () => {
  assert.ok(
    composeContent.includes("condition: service_healthy"),
    "web service must wait for server healthcheck"
  );
});

await test("P4-DCK-17: Compose passes required environment variables", () => {
  assert.ok(
    composeContent.includes("NODE_ENV=production"),
    "Compose must configure NODE_ENV=production"
  );
  assert.ok(
    composeContent.includes("CORS_ORIGIN"),
    "Compose must pass CORS_ORIGIN"
  );
  assert.ok(
    composeContent.includes("GITHUB_TOKEN"),
    "Compose must pass GITHUB_TOKEN"
  );
  assert.ok(
    composeContent.includes("NEXT_PUBLIC_API_URL"),
    "Compose must pass NEXT_PUBLIC_API_URL"
  );
});

// ----------------------------------------------------
// 4. Dockerignore & Build Context Safety
// ----------------------------------------------------
console.log("\n--- 4. Dockerignore & Build Context Safety ---");

const rootDockerignore = join(rootDir, ".dockerignore");
const serverDockerignore = join(rootDir, "server/.dockerignore");
const webDockerignore = join(rootDir, "web/.dockerignore");

await test("P4-DCK-18: .dockerignore files exist at root, server/, and web/", () => {
  assert.ok(existsSync(rootDockerignore), "Root .dockerignore must exist");
  assert.ok(existsSync(serverDockerignore), "Server .dockerignore must exist");
  assert.ok(existsSync(webDockerignore), "Web .dockerignore must exist");
});

await test("P4-DCK-19: .dockerignore files exclude node_modules and .env files", () => {
  const rootText = readFileSync(rootDockerignore, "utf-8");
  const serverText = readFileSync(serverDockerignore, "utf-8");
  const webText = readFileSync(webDockerignore, "utf-8");

  for (const [name, text] of [
    ["Root", rootText],
    ["Server", serverText],
    ["Web", webText],
  ]) {
    assert.ok(text.includes("node_modules"), `${name} must ignore node_modules`);
    assert.ok(text.includes(".env"), `${name} must ignore .env files`);
  }
});

// ----------------------------------------------------
// 5. Next.js Standalone Build Artifact Verification
// ----------------------------------------------------
console.log("\n--- 5. Next.js Standalone Build Artifact Verification ---");

await test("P4-DCK-20: Standalone server.js bundle exists in web/.next/standalone", () => {
  const standaloneServerPath = join(rootDir, "web/.next/standalone/server.js");
  assert.ok(
    existsSync(standaloneServerPath),
    "web/.next/standalone/server.js must be generated by next build"
  );
});

// ----------------------------------------------------
// Summary
// ----------------------------------------------------
console.log("\n==================================================");
console.log(`STEP 6 TEST SUMMARY: ${passes.length} passed, ${failures.length} failed`);
console.log("==================================================\n");

if (failures.length > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
