/**
 * Phase 4 Step 4 Verification Suite: API Health, Readiness & Endpoint Improvements
 */

process.env.NODE_ENV = "test";

import assert from "node:assert";
import http from "node:http";

import { app } from "../../server/dist/server.js";
import { config } from "../../server/dist/config/env.js";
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
console.log("PHASE 4 STEP 4: API HEALTH & ENDPOINT IMPROVEMENTS");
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
              resolve({ status: res.statusCode, headers: res.headers, body: parsed, rawBody: resBody });
            } catch {
              resolve({ status: res.statusCode, headers: res.headers, body: null, rawBody: resBody });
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
// 1. Health & Readiness Endpoints
// ----------------------------------------------------
console.log("--- 1. Health & Readiness Endpoints ---");

await test("P4-API-1: GET /api/health returns HTTP 200 and valid JSON", async () => {
  const res = await makeRequest({ path: "/api/health" });
  assert.strictEqual(res.status, 200);
  assert.ok(res.body);
  assert.strictEqual(res.body.success, true);
});

await test("P4-API-2: Health response contains status, uptime, timestamp, environment, and memory information", async () => {
  const res = await makeRequest({ path: "/api/health" });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.status, "healthy");
  assert.strictEqual(typeof res.body.uptime, "number");
  assert.ok(res.body.uptime >= 0);
  assert.ok(typeof res.body.timestamp === "string" && !isNaN(Date.parse(res.body.timestamp)));
  assert.strictEqual(typeof res.body.environment, "string");
  assert.ok(res.body.memory);
  assert.strictEqual(typeof res.body.memory.heapUsedMb, "number");
  assert.strictEqual(typeof res.body.memory.heapTotalMb, "number");
  assert.strictEqual(typeof res.body.memory.rssMb, "number");
  assert.ok(res.body.repositories);
  assert.strictEqual(typeof res.body.repositories.count, "number");
});

await test("P4-API-3: Health response does not expose GITHUB_TOKEN or filesystem paths", async () => {
  const res = await makeRequest({ path: "/api/health" });
  const raw = res.rawBody;

  if (config.githubToken) {
    assert.ok(!raw.includes(config.githubToken), "Token must not be in health response");
  }
  assert.ok(!raw.includes("C:\\"), "Filesystem paths must not be in health response");
  assert.ok(!raw.includes("Users/"), "Filesystem paths must not be in health response");
  assert.ok(!raw.includes(".env"), "Env file reference must not be in health response");
});

await test("P4-API-4: Health endpoint succeeds when GITHUB_TOKEN is absent", async () => {
  const originalToken = config.githubToken;
  try {
    config.githubToken = undefined;
    const res = await makeRequest({ path: "/api/health" });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.status, "healthy");
  } finally {
    config.githubToken = originalToken;
  }
});

await test("P4-API-5: GET /api/ready returns the correct readiness status", async () => {
  const res = await makeRequest({ path: "/api/ready" });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.success, true);
  assert.strictEqual(res.body.status, "ready");
  assert.strictEqual(res.body.storage, "connected");
  assert.ok(typeof res.body.timestamp === "string");
});

// ----------------------------------------------------
// 2. Request Handling, Validation & Status Codes
// ----------------------------------------------------
console.log("\n--- 2. Request Handling & Status Codes ---");

await test("P4-API-6: Malformed API requests still return HTTP 400", async () => {
  const resBadJson = await makeRequest(
    { path: "/api/repositories/analyze", method: "POST", headers: { "content-type": "application/json" } },
    "{ not a valid json"
  );
  assert.strictEqual(resBadJson.status, 400);

  const resEmptyBody = await makeRequest(
    { path: "/api/repositories/analyze", method: "POST", headers: { "content-type": "application/json" } },
    {}
  );
  assert.strictEqual(resEmptyBody.status, 400);
  assert.strictEqual(resEmptyBody.body.success, false);
});

await test("P4-API-7: Unknown routes still return HTTP 404", async () => {
  const resUnknown = await makeRequest({ path: "/api/unsupported-endpoint-404" });
  assert.strictEqual(resUnknown.status, 404);
  assert.strictEqual(resUnknown.body.success, false);
  assert.ok(resUnknown.body.message.includes("not found"));
  assert.strictEqual(resUnknown.body.error?.code, "NOT_FOUND");
});

await test("P4-API-8: Internal errors return sanitized responses in production", async () => {
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";

  try {
    const { errorHandlerMiddleware } = await import(
      "../../server/dist/middleware/error.middleware.js"
    );

    let sentStatus = 0;
    let sentBody = null;
    const mockRes = {
      status: (s) => {
        sentStatus = s;
        return {
          json: (b) => {
            sentBody = b;
          },
        };
      },
    };
    const mockReq = { method: "GET", originalUrl: "/api/error-test" };

    const simulatedError = new Error("Simulated internal db error with file C:\\secret\\key.pem");
    errorHandlerMiddleware(simulatedError, mockReq, mockRes, () => {});

    assert.strictEqual(sentStatus, 500);
    assert.strictEqual(sentBody.success, false);
    assert.strictEqual(sentBody.message, "An internal server error occurred. Please try again later.");
    assert.ok(!JSON.stringify(sentBody).includes("secret"));
    assert.ok(!JSON.stringify(sentBody).includes("C:\\"));
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
});

// ----------------------------------------------------
// 3. Rate Limiting, Security & Consistency
// ----------------------------------------------------
console.log("\n--- 3. Rate Limiting, Security & Consistency ---");

await test("P4-API-9: Rate limiting from Step 1 remains functional", async () => {
  const testLimiter = createRateLimiter({
    windowMs: 5000,
    maxRequests: 2,
    message: "Rate limit reached for API test",
  });

  const mockReq = { headers: {}, socket: { remoteAddress: "10.0.0.99" } };
  const headers = {};
  let lastStatus = 200;
  let lastBody = null;

  const mockRes = {
    setHeader: (k, v) => (headers[k] = v),
    status: (s) => {
      lastStatus = s;
      return { json: (b) => (lastBody = b) };
    },
  };

  let nextCalled = 0;
  testLimiter(mockReq, mockRes, () => nextCalled++);
  assert.strictEqual(nextCalled, 1);

  testLimiter(mockReq, mockRes, () => nextCalled++);
  assert.strictEqual(nextCalled, 2);

  testLimiter(mockReq, mockRes, () => nextCalled++);
  assert.strictEqual(nextCalled, 2);
  assert.strictEqual(lastStatus, 429);
  assert.strictEqual(lastBody.success, false);
});

await test("P4-API-10: CORS/security headers from Step 1 remain functional", async () => {
  const res = await makeRequest({ path: "/api/health" });
  assert.strictEqual(res.headers["x-content-type-options"], "nosniff");
  assert.strictEqual(res.headers["x-frame-options"], "DENY");
  assert.strictEqual(res.headers["x-xss-protection"], "0");
  assert.strictEqual(res.headers["referrer-policy"], "strict-origin-when-cross-origin");
});

await test("P4-API-11: Existing frontend-compatible response structures remain valid", async () => {
  const res = await makeRequest({ path: "/api/repositories" });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.success, true);
  assert.ok(Array.isArray(res.body.repositories));
});

await test("P4-API-12: No sensitive environment values appear in API responses", async () => {
  const endpoints = ["/api/health", "/api/ready", "/api/repositories"];
  for (const endpoint of endpoints) {
    const res = await makeRequest({ path: endpoint });
    const raw = res.rawBody;
    if (config.githubToken) {
      assert.ok(!raw.includes(config.githubToken), `Token leaked in ${endpoint}`);
    }
    assert.ok(!raw.includes("PRIVATE KEY"), `Private key leaked in ${endpoint}`);
  }
});

// ----------------------------------------------------
// Summary
// ----------------------------------------------------
console.log("\n==================================================");
console.log(`STEP 4 TEST SUMMARY: ${passes.length} passed, ${failures.length} failed`);
console.log("==================================================\n");

if (failures.length > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
