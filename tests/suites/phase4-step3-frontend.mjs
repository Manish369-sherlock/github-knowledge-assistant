/**
 * Phase 4 Step 3 Verification Suite: Frontend Production Readiness
 * Tests the MarkdownViewer component logic and frontend configuration guarantees.
 * Runs as pure Node.js — no browser required.
 */

import assert from "node:assert";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = join(dirname(fileURLToPath(import.meta.url)), "../..");
const WEB_DIR = join(rootDir, "web");
const PAGE_PATH = join(WEB_DIR, "app/page.tsx");
const MARKDOWN_PATH = join(WEB_DIR, "app/components/MarkdownViewer.tsx");

const passes = [];
const failures = [];

const test = (name, fn) => {
  try {
    fn();
    passes.push(name);
    console.log(`  ✓ PASS: ${name}`);
  } catch (err) {
    failures.push({ name, error: err });
    console.error(`  ✗ FAIL: ${name}`);
    console.error(`    ${err.message}`);
  }
};

console.log("\n==================================================");
console.log("PHASE 4 STEP 3: FRONTEND PRODUCTION READINESS TESTS");
console.log("==================================================\n");

const pageSource = readFileSync(PAGE_PATH, "utf-8");
const markdownSource = readFileSync(MARKDOWN_PATH, "utf-8");

// ─── 1. API URL Configuration ────────────────────────────────────────────────
console.log("--- 1. API URL Configuration ---");

test("P4-FE-1: Frontend page.tsx uses NEXT_PUBLIC_API_URL env variable", () => {
  assert.ok(
    pageSource.includes("process.env.NEXT_PUBLIC_API_URL"),
    "Must reference process.env.NEXT_PUBLIC_API_URL"
  );
});

test("P4-FE-2: Development fallback uses localhost:4000/api (not production hardcoding)", () => {
  assert.ok(
    pageSource.includes(`"http://localhost:4000/api"`),
    "Must have dev fallback"
  );
  assert.ok(
    pageSource.includes(`process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000/api"`),
    "localhost must only appear as fallback, not standalone"
  );
});

test("P4-FE-3: No accidental hardcoded API URL without env var guard", () => {
  const lines = pageSource.split("\n");
  let hardcodedCount = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (
      (trimmed.includes("http://localhost:4000") || trimmed.includes("127.0.0.1:4000")) &&
      !trimmed.includes("NEXT_PUBLIC_API_URL") &&
      !trimmed.startsWith("//") &&
      !trimmed.startsWith("*")
    ) {
      hardcodedCount++;
    }
  }
  assert.strictEqual(
    hardcodedCount,
    0,
    `Found ${hardcodedCount} hardcoded API URL references without env var guard`
  );
});

// ─── 2. Markdown Rendering ────────────────────────────────────────────────────
console.log("\n--- 2. Markdown Rendering ---");

test("P4-FE-4: MarkdownViewer component file exists", () => {
  assert.ok(existsSync(MARKDOWN_PATH), "MarkdownViewer.tsx must exist");
});

test("P4-FE-5: Headings (h1, h2, h3) are rendered", () => {
  assert.ok(markdownSource.includes("<h1"), "Must render h1 headings");
  assert.ok(markdownSource.includes("<h2"), "Must render h2 headings");
  assert.ok(markdownSource.includes("<h3"), "Must render h3 headings");
});

test("P4-FE-6: Unordered and ordered lists are rendered", () => {
  assert.ok(markdownSource.includes("<ul"), "Must render unordered lists");
  assert.ok(markdownSource.includes("<ol"), "Must render ordered lists");
  assert.ok(markdownSource.includes("<li"), "Must render list items");
});

test("P4-FE-7: Inline code is rendered with code element", () => {
  assert.ok(
    markdownSource.includes("<code"),
    "Must render inline code with <code> element"
  );
});

test("P4-FE-8: Fenced code blocks are rendered with language label", () => {
  assert.ok(
    markdownSource.includes("```") || markdownSource.includes("startsWith(\"```\")"),
    "Must handle fenced code blocks"
  );
  assert.ok(
    markdownSource.includes("CodeBlock"),
    "Must use CodeBlock component for fenced blocks"
  );
  assert.ok(
    markdownSource.includes("language"),
    "Must display language label"
  );
});

test("P4-FE-9: Bold and italic text rendering is supported", () => {
  assert.ok(
    markdownSource.includes("<strong"),
    "Must render bold with <strong>"
  );
  assert.ok(
    markdownSource.includes("<em"),
    "Must render italic with <em>"
  );
});

// ─── 3. Code Copy Functionality ─────────────────────────────────────────────
console.log("\n--- 3. Code Copy Functionality ---");

test("P4-FE-10: Copy button exists in CodeBlock component", () => {
  assert.ok(
    markdownSource.includes("Copy") && markdownSource.includes("clipboard"),
    "Must have Copy button with clipboard API"
  );
});

test("P4-FE-11: Copied confirmation state exists", () => {
  assert.ok(
    markdownSource.includes("Copied") || markdownSource.includes("copied"),
    "Must show Copied confirmation state"
  );
});

test("P4-FE-12: Copy state auto-resets (setTimeout)", () => {
  assert.ok(
    markdownSource.includes("setTimeout"),
    "Must reset Copy state with setTimeout"
  );
});

// ─── 4. Security – No dangerouslySetInnerHTML ─────────────────────────────────
console.log("\n--- 4. Security ---");

test("P4-FE-13: MarkdownViewer does NOT use dangerouslySetInnerHTML", () => {
  assert.ok(
    !markdownSource.includes("dangerouslySetInnerHTML"),
    "Must NOT use dangerouslySetInnerHTML in MarkdownViewer"
  );
});

test("P4-FE-14: page.tsx does NOT use dangerouslySetInnerHTML on assistant content", () => {
  assert.ok(
    !pageSource.includes("dangerouslySetInnerHTML"),
    "Must NOT use dangerouslySetInnerHTML in page.tsx"
  );
});

test("P4-FE-15: External links use rel=noopener noreferrer", () => {
  assert.ok(
    markdownSource.includes("noopener") && markdownSource.includes("noreferrer"),
    "External links must use rel=noopener noreferrer"
  );
});

test("P4-FE-16: Link URL safety check blocks javascript: and data: URLs", () => {
  assert.ok(
    markdownSource.includes("isSafe") || markdownSource.includes("https?://"),
    "Must validate link URLs before rendering"
  );
});

// ─── 5. Chat UX ───────────────────────────────────────────────────────────────
console.log("\n--- 5. Chat UX ---");

test("P4-FE-17: Clear conversation button exists", () => {
  assert.ok(
    pageSource.includes("clearConversation") || pageSource.includes("Clear conversation"),
    "Must have clear conversation control"
  );
});

test("P4-FE-18: Sample questions are shown when no conversation exists", () => {
  assert.ok(
    pageSource.includes("SAMPLE_QUESTIONS") || pageSource.includes("Sample questions"),
    "Must show sample questions in empty state"
  );
});

test("P4-FE-19: Loading/spinner UI exists for analyzing state", () => {
  assert.ok(
    pageSource.includes("animate-spin") || pageSource.includes("Analyzing"),
    "Must show loading indicator while analyzing"
  );
});

test("P4-FE-20: Error state with retry capability exists", () => {
  assert.ok(
    pageSource.includes("retryLastQuestion") || pageSource.includes("Retry"),
    "Must show retry option in error state"
  );
});

// ─── 6. Coverage/Truncation UI ─────────────────────────────────────────────────
console.log("\n--- 6. Coverage/Truncation UI ---");

test("P4-FE-21: Coverage information is displayed (indexedFiles, skippedFiles etc.)", () => {
  assert.ok(
    pageSource.includes("coverage") && pageSource.includes("indexedFiles"),
    "Must display coverage/indexing metadata from API"
  );
});

test("P4-FE-22: isTruncated warning is shown to users", () => {
  assert.ok(
    pageSource.includes("isTruncated") && pageSource.includes("⚠"),
    "Must warn user when repository was only partially indexed"
  );
});

test("P4-FE-23: ingestionMethod badge is shown when available", () => {
  assert.ok(
    pageSource.includes("ingestionMethod"),
    "Must show ingestionMethod from coverage metadata"
  );
});

// ─── 7. Accessibility ────────────────────────────────────────────────────────
console.log("\n--- 7. Accessibility ---");

test("P4-FE-24: Buttons have aria-label attributes for screen readers", () => {
  const ariaLabelCount = (pageSource.match(/aria-label=/g) || []).length;
  assert.ok(ariaLabelCount >= 3, `Must have at least 3 aria-label attributes; found ${ariaLabelCount}`);
});

test("P4-FE-25: Live regions are used for dynamic content", () => {
  assert.ok(
    pageSource.includes("aria-live"),
    "Must use aria-live for dynamic conversation updates"
  );
});

test("P4-FE-26: Form inputs have aria-label attributes", () => {
  assert.ok(
    pageSource.includes(`aria-label="GitHub repository URL"`) ||
    pageSource.includes(`aria-label="Your question`),
    "Input elements must have aria-label attributes"
  );
});

// ─── Summary ─────────────────────────────────────────────────────────────────
console.log("\n==================================================");
console.log(`STEP 3 TEST SUMMARY: ${passes.length} passed, ${failures.length} failed`);
console.log("==================================================\n");

if (failures.length > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
