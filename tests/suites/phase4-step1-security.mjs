/**
 * Phase 4 Step 1 Verification Suite: Security, CORS, Rate Limiting, Input Validation & Error Handling
 */

process.env.NODE_ENV = "test";

import assert from "node:assert";
import http from "node:http";

import { app } from "../../server/dist/server.js";
import {
  corsMiddleware,
  getAllowedOrigins,
} from "../../server/dist/middleware/cors.middleware.js";
import { createRateLimiter } from "../../server/dist/middleware/rate-limiter.middleware.js";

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
console.log("PHASE 4 STEP 1: SECURITY & SERVER HARDENING TESTS");
console.log("==================================================\n");

// Helper to make mock requests against the Express app
const makeRequest = (options, body = null) => {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      const reqOpts = {
        hostname: "127.0.0.1",
        port,
        path: options.path,
        method: options.method || "GET",
        headers: options.headers || {},
      };

      const req = http.request(reqOpts, (res) => {
        let resBody = "";
        res.on("data", (chunk) => (resBody += chunk));
        res.on("end", () => {
          server.close(() => {
            try {
              const parsed = JSON.parse(resBody);
              resolve({ status: res.statusCode, headers: res.headers, body: parsed });
            } catch {
              resolve({ status: res.statusCode, headers: res.headers, body: resBody });
            }
          });
        });
      });

      req.on("error", (err) => {
        server.close();
        reject(err);
      });

      if (body) {
        req.write(typeof body === "string" ? body : JSON.stringify(body));
      }
      req.end();
    });
  });
};

// ----------------------------------------------------
// 1. CORS & Security Headers
// ----------------------------------------------------
console.log("--- 1. CORS & Security Headers ---");

await test("P4-SEC-1: Standard security headers are applied to responses", async () => {
  const res = await makeRequest({ path: "/api/health" });
  assert.strictEqual(res.headers["x-content-type-options"], "nosniff");
  assert.strictEqual(res.headers["x-frame-options"], "DENY");
  assert.strictEqual(res.headers["x-xss-protection"], "0");
  assert.strictEqual(res.headers["referrer-policy"], "strict-origin-when-cross-origin");
});

await test("P4-CORS-1: OPTIONS preflight returns 204 No Content", async () => {
  const res = await makeRequest({
    path: "/api/repositories/search",
    method: "OPTIONS",
    headers: {
      origin: "http://localhost:3000",
      "access-control-request-method": "POST",
    },
  });
  assert.strictEqual(res.status, 204);
  assert.strictEqual(res.headers["access-control-allow-origin"], "http://localhost:3000");
  assert.ok(res.headers["access-control-allow-methods"].includes("POST"));
});

await test("P4-CORS-2: Rejects unauthorized origins when allowlist is configured", async () => {
  process.env.CORS_ORIGIN = "https://app.example.com,https://frontend.vercel.app";
  const allowed = getAllowedOrigins();
  assert.deepStrictEqual(allowed, ["https://app.example.com", "https://frontend.vercel.app"]);

  const res = await makeRequest({
    path: "/api/health",
    headers: { origin: "https://malicious-site.com" },
  });
  assert.strictEqual(res.headers["access-control-allow-origin"], undefined);

  const allowedRes = await makeRequest({
    path: "/api/health",
    headers: { origin: "https://frontend.vercel.app" },
  });
  assert.strictEqual(allowedRes.headers["access-control-allow-origin"], "https://frontend.vercel.app");

  delete process.env.CORS_ORIGIN;
});

// ----------------------------------------------------
// 2. Input Validation
// ----------------------------------------------------
console.log("\n--- 2. Input Validation ---");

await test("P4-VAL-1: Rejects missing or non-GitHub repository URLs with HTTP 400", async () => {
  const resEmpty = await makeRequest(
    { path: "/api/repositories/analyze", method: "POST", headers: { "content-type": "application/json" } },
    { repositoryUrl: "" }
  );
  assert.strictEqual(resEmpty.status, 400);
  assert.strictEqual(resEmpty.body.success, false);

  const resGitlab = await makeRequest(
    { path: "/api/repositories/analyze", method: "POST", headers: { "content-type": "application/json" } },
    { repositoryUrl: "https://gitlab.com/owner/repo" }
  );
  assert.strictEqual(resGitlab.status, 400);
  assert.strictEqual(resGitlab.body.success, false);
});

await test("P4-VAL-2: Rejects directory traversal in repository URLs with HTTP 400", async () => {
  const resTraversal = await makeRequest(
    { path: "/api/repositories/analyze", method: "POST", headers: { "content-type": "application/json" } },
    { repositoryUrl: "https://github.com/../../etc/passwd" }
  );
  assert.strictEqual(resTraversal.status, 400);
  assert.strictEqual(resTraversal.body.success, false);
});

await test("P4-VAL-3: Rejects malformed search payloads with HTTP 400", async () => {
  const resNoQuery = await makeRequest(
    { path: "/api/repositories/search", method: "POST", headers: { "content-type": "application/json" } },
    { repositoryId: "facebook/react", query: "" }
  );
  assert.strictEqual(resNoQuery.status, 400);

  const resBadId = await makeRequest(
    { path: "/api/repositories/search", method: "POST", headers: { "content-type": "application/json" } },
    { repositoryId: "invalidrepo-no-slash", query: "What is React?" }
  );
  assert.strictEqual(resBadId.status, 400);
});

await test("P4-VAL-4: Rejects invalid parameters in DELETE route with HTTP 400", async () => {
  const resBadParams = await makeRequest({
    path: "/api/repositories/test..owner/invalid..repo",
    method: "DELETE",
  });
  assert.strictEqual(resBadParams.status, 400);
  assert.strictEqual(resBadParams.body.success, false);
});

// ----------------------------------------------------
// 3. Rate Limiter Middleware
// ----------------------------------------------------
console.log("\n--- 3. Rate Limiter ---");

await test("P4-RAT-1: Attaches rate limit headers and blocks when quota exceeded", async () => {
  const testLimiter = createRateLimiter({
    windowMs: 5000,
    maxRequests: 3,
    message: "Rate limit reached for test",
  });

  const mockReq = { headers: {}, socket: { remoteAddress: "192.168.1.100" } };
  const headers = {};
  let lastStatus = 200;
  let lastBody = null;

  const mockRes = {
    setHeader: (k, v) => (headers[k] = v),
    status: (s) => {
      lastStatus = s;
      return {
        json: (b) => (lastBody = b),
      };
    },
  };

  let nextCalled = 0;
  const next = () => nextCalled++;

  // Request 1
  testLimiter(mockReq, mockRes, next);
  assert.strictEqual(nextCalled, 1);
  assert.strictEqual(headers["RateLimit-Remaining"], 2);

  // Request 2
  testLimiter(mockReq, mockRes, next);
  assert.strictEqual(nextCalled, 2);
  assert.strictEqual(headers["RateLimit-Remaining"], 1);

  // Request 3
  testLimiter(mockReq, mockRes, next);
  assert.strictEqual(nextCalled, 3);
  assert.strictEqual(headers["RateLimit-Remaining"], 0);

  // Request 4 -> should be rejected with 429
  testLimiter(mockReq, mockRes, next);
  assert.strictEqual(nextCalled, 3); // next not called
  assert.strictEqual(lastStatus, 429);
  assert.strictEqual(lastBody.success, false);
});

// ----------------------------------------------------
// 4. Centralized Error Handling & 404
// ----------------------------------------------------
console.log("\n--- 4. Error Handling & 404 ---");

await test("P4-ERR-1: Returns clean 404 JSON for unmatched routes", async () => {
  const res = await makeRequest({ path: "/api/unknown-route-12345" });
  assert.strictEqual(res.status, 404);
  assert.strictEqual(res.body.success, false);
  assert.ok(res.body.message.includes("not found"));
});

// ----------------------------------------------------
// Summary
// ----------------------------------------------------
console.log("\n==================================================");
console.log(`STEP 1 TEST SUMMARY: ${passes.length} passed, ${failures.length} failed`);
console.log("==================================================\n");

if (failures.length > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
