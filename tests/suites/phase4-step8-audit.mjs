/**
 * Phase 4 Step 8 Verification Suite: Final Production Audit & System Integrity
 */

import assert from "node:assert";
import http from "node:http";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, "../..");

import { app } from "../../server/dist/server.js";
import { config } from "../../server/dist/config/env.js";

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
console.log("PHASE 4 STEP 8: FINAL PRODUCTION SYSTEM AUDIT");
console.log("==================================================\n");

// Helper to scan directory recursively
const scanDir = (dir, callback, ignoreDirs = ["node_modules", ".next", "dist", ".git"]) => {
  if (!existsSync(dir)) return;
  const entries = readdirSync(dir);
  for (const entry of entries) {
    if (ignoreDirs.includes(entry)) continue;
    const fullPath = join(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      scanDir(fullPath, callback, ignoreDirs);
    } else {
      callback(fullPath);
    }
  }
};

// ----------------------------------------------------
// 1. Secret Scanning Across Codebase
// ----------------------------------------------------
console.log("--- 1. Secret Scanning & Credential Safety ---");

await test("P4-AUD-1: Zero real GitHub PATs or private keys present in repository files", () => {
  const scannedFiles = [];
  const dangerousPatterns = [
    /ghp_[a-zA-Z0-9]{30,}/,
    /github_pat_[a-zA-Z0-9]{50,}/,
    /-----BEGIN\s+(?:RSA\s+)?PRIVATE\s+KEY-----/,
    /AKIA[0-9A-Z]{16}/,
  ];

  const violations = [];

  const checkFile = (filePath) => {
    const ext = extname(filePath).toLowerCase();
    // Scan text/code files
    if ([".ts", ".tsx", ".js", ".jsx", ".mjs", ".json", ".md", ".yml", ".yaml", ".env.example"].includes(ext)) {
      scannedFiles.push(filePath);
      const content = readFileSync(filePath, "utf-8");
      for (const pat of dangerousPatterns) {
        if (pat.test(content)) {
          violations.push({ filePath, pattern: pat.toString() });
        }
      }
    }
  };

  scanDir(join(rootDir, "server/src"), checkFile);
  scanDir(join(rootDir, "web/app"), checkFile);
  scanDir(join(rootDir, "tests"), checkFile);
  scanDir(join(rootDir, ".github"), checkFile);
  checkFile(join(rootDir, "README.md"));
  checkFile(join(rootDir, "docker-compose.yml"));
  checkFile(join(rootDir, ".env.example"));

  assert.strictEqual(
    violations.length,
    0,
    `Found credentials in files: ${JSON.stringify(violations)}`
  );
  assert.ok(scannedFiles.length > 20, "Should have scanned at least 20 files");
});

// ----------------------------------------------------
// 2. Git & Container Protection
// ----------------------------------------------------
console.log("\n--- 2. Build & Git Protection ---");

await test("P4-AUD-2: .gitignore shields environment files and build outputs", () => {
  const gitignorePath = join(rootDir, ".gitignore");
  assert.ok(existsSync(gitignorePath), ".gitignore must exist");
  const content = readFileSync(gitignorePath, "utf-8");

  assert.ok(content.includes(".env"), ".gitignore must ignore .env");
  assert.ok(content.includes("node_modules"), ".gitignore must ignore node_modules");
  assert.ok(content.includes("dist"), ".gitignore must ignore dist");
  assert.ok(content.includes(".next"), ".gitignore must ignore .next");
});

await test("P4-AUD-3: .dockerignore shields build context across all layers", () => {
  const rootD = join(rootDir, ".dockerignore");
  const srvD = join(rootDir, "server/.dockerignore");
  const webD = join(rootDir, "web/.dockerignore");

  assert.ok(existsSync(rootD), "Root .dockerignore must exist");
  assert.ok(existsSync(srvD), "Server .dockerignore must exist");
  assert.ok(existsSync(webD), "Web .dockerignore must exist");

  const rootText = readFileSync(rootD, "utf-8");
  assert.ok(rootText.includes(".env"), "Root .dockerignore must ignore .env");
  assert.ok(rootText.includes("node_modules"), "Root .dockerignore must ignore node_modules");
});

// ----------------------------------------------------
// 3. Root Workspace Completeness
// ----------------------------------------------------
console.log("\n--- 3. Workspace Scripts & Tooling ---");

await test("P4-AUD-4: Root package.json defines all required lifecycle scripts", () => {
  const pkgPath = join(rootDir, "package.json");
  assert.ok(existsSync(pkgPath), "Root package.json must exist");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf-8"));

  assert.ok(pkg.scripts.test, "Root must define 'test' script");
  assert.ok(pkg.scripts.build, "Root must define 'build' script");
  assert.ok(pkg.scripts.start, "Root must define 'start' script");
  assert.ok(pkg.scripts["dev:server"], "Root must define 'dev:server' script");
  assert.ok(pkg.scripts["dev:web"], "Root must define 'dev:web' script");
  assert.ok(pkg.scripts["build:server"], "Root must define 'build:server' script");
  assert.ok(pkg.scripts["build:web"], "Root must define 'build:web' script");
});

// ----------------------------------------------------
// 4. Container & Orchestration Specifications
// ----------------------------------------------------
console.log("\n--- 4. Container & Orchestration Compliance ---");

await test("P4-AUD-5: Dockerfiles and Compose configurations satisfy production standards", () => {
  const srvDock = readFileSync(join(rootDir, "server/Dockerfile"), "utf-8");
  const webDock = readFileSync(join(rootDir, "web/Dockerfile"), "utf-8");
  const compose = readFileSync(join(rootDir, "docker-compose.yml"), "utf-8");

  // Non-root security
  assert.ok(srvDock.includes("USER node"), "Server Dockerfile must use non-root 'node'");
  assert.ok(webDock.includes("USER nextjs"), "Web Dockerfile must use non-root 'nextjs'");

  // Healthchecks
  assert.ok(srvDock.includes("HEALTHCHECK"), "Server Dockerfile must include HEALTHCHECK");
  assert.ok(webDock.includes("HEALTHCHECK"), "Web Dockerfile must include HEALTHCHECK");

  // Compose volumes & healthcheck dependencies
  assert.ok(compose.includes("server-data:/app/data"), "Compose must mount server-data volume");
  assert.ok(compose.includes("condition: service_healthy"), "Compose must require service_healthy");
});

// ----------------------------------------------------
// 5. Runtime Diagnostics & Probes
// ----------------------------------------------------
console.log("\n--- 5. Runtime Diagnostics & Probe Validation ---");

const makeRequest = (path) => {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      http.get(`http://127.0.0.1:${port}${path}`, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => {
          server.close(() => {
            try {
              resolve({ status: res.statusCode, data: JSON.parse(body) });
            } catch {
              resolve({ status: res.statusCode, data: body });
            }
          });
        });
      }).on("error", (err) => {
        server.close();
        reject(err);
      });
    });
  });
};

await test("P4-AUD-6: /api/health returns operational status with sanitized data", async () => {
  const res = await makeRequest("/api/health");
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.data.status, "healthy");
  assert.ok(typeof res.data.uptime === "number");
  assert.ok(res.data.memory, "Memory stats must be present");

  // Verify no credentials leaked
  const jsonStr = JSON.stringify(res.data);
  assert.ok(!jsonStr.includes("ghp_"));
  assert.ok(!jsonStr.includes("token"));
});

await test("P4-AUD-7: /api/ready probe reports storage accessibility", async () => {
  const res = await makeRequest("/api/ready");
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.data.success, true);
  assert.strictEqual(res.data.status, "ready");
  assert.strictEqual(res.data.storage, "connected");
});

// ----------------------------------------------------
// Summary
// ----------------------------------------------------
console.log("\n==================================================");
console.log(`STEP 8 AUDIT SUMMARY: ${passes.length} passed, ${failures.length} failed`);
console.log("==================================================\n");

if (failures.length > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
