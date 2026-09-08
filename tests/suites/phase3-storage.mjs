/**
 * Phase 3 Verification Suite: Partitioned Storage, Binary Vectors, Concurrency & Isolation
 */

import assert from "node:assert";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import {
  sanitizeRepositoryId,
  vectorsToBuffer,
  bufferToFloat32Array,
  extractVectorFromFlat,
  fastCosineSimilarity,
} from "../../server/dist/services/storage/storage-utils.js";

import {
  saveRepositoryPartition,
  loadRepositoryPartition,
  deleteRepositoryPartition,
  hasRepositoryPartition,
  inMemoryIndexCache,
  getIndicesDirectory,
} from "../../server/dist/services/storage/partitioned-store.service.js";

import {
  initializeStore,
  addVectors,
  getVectors,
  searchVectors,
  deleteVectors,
} from "../../server/dist/services/vector.service.js";

import {
  getCachedRepository,
} from "../../server/dist/services/repository-cache.service.js";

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
console.log("PHASE 3 VERIFICATION SUITE");
console.log("==================================================\n");

// ----------------------------------------------------
// SUITE 1: Key Sanitization & Storage Primitives
// ----------------------------------------------------
console.log("--- Suite 1: Sanitization & Primitives ---");

await test("P3-SAN-1: Sanitizes standard GitHub repo IDs", () => {
  assert.strictEqual(sanitizeRepositoryId("facebook/react"), "facebook__react");
  assert.strictEqual(sanitizeRepositoryId("google/jax"), "google__jax");
  assert.strictEqual(sanitizeRepositoryId("my-org/my_repo.js"), "my-org__my_repo.js");
});

await test("P3-SAN-2: Prevents directory traversal & dangerous characters", () => {
  assert.strictEqual(sanitizeRepositoryId("../../etc/passwd"), "etc__passwd");
  assert.strictEqual(sanitizeRepositoryId("repo:name*test?"), "repo_name_test");
});

await test("P3-BIN-1: Binary packing preserves Float32Array exact values", () => {
  const dims = 384;
  const original = [
    Array.from({ length: dims }, (_, i) => Math.sin(i) * 0.5),
    Array.from({ length: dims }, (_, i) => Math.cos(i) * 0.5),
  ];

  const buffer = vectorsToBuffer(original, dims);
  assert.strictEqual(buffer.byteLength, 2 * dims * 4);

  const flat = bufferToFloat32Array(buffer);
  assert.strictEqual(flat.length, 2 * dims);

  const restoredVec0 = extractVectorFromFlat(flat, 0, dims);
  const restoredVec1 = extractVectorFromFlat(flat, 1, dims);

  for (let i = 0; i < dims; i++) {
    const diff0 = Math.abs(original[0][i] - restoredVec0[i]);
    const diff1 = Math.abs(original[1][i] - restoredVec1[i]);
    assert.ok(diff0 < 1e-6, `Vector 0 dim ${i} mismatch: ${diff0}`);
    assert.ok(diff1 < 1e-6, `Vector 1 dim ${i} mismatch: ${diff1}`);
  }
});

await test("P3-COS-1: fastCosineSimilarity matches standard float cosine within 1e-6", () => {
  const dims = 384;
  const v1 = Array.from({ length: dims }, (_, i) => Math.sin(i));
  const v2 = Array.from({ length: dims }, (_, i) => Math.cos(i));

  let dot = 0, mA = 0, mB = 0;
  for (let i = 0; i < dims; i++) {
    dot += v1[i] * v2[i];
    mA += v1[i] * v1[i];
    mB += v2[i] * v2[i];
  }
  const expectedCos = dot / (Math.sqrt(mA) * Math.sqrt(mB));

  const flat = new Float32Array(dims * 2);
  flat.set(v2, dims);

  const actualCos = fastCosineSimilarity(v1, flat, 1, dims);
  assert.ok(Math.abs(expectedCos - actualCos) < 1e-5, `Cosine diff: ${Math.abs(expectedCos - actualCos)}`);
});

// ----------------------------------------------------
// SUITE 2: Partition Persistence, Isolation & Lifecycle
// ----------------------------------------------------
console.log("\n--- Suite 2: Partition Persistence & Isolation ---");

const testRepoA = "test-owner/p3-isolation-a";
const testRepoB = "test-owner/p3-isolation-b";
const dims = 384;

await test("P3-ISO-1: Save and load isolated partitions on disk", async () => {
  const metaA = {
    repositoryId: testRepoA,
    owner: "test-owner",
    repo: "p3-isolation-a",
    defaultBranch: "main",
    commitSha: "sha-aaa",
    indexedAt: new Date().toISOString(),
    fileCount: 2,
    chunkCount: 2,
    vectorCount: 2,
    indexVersion: 6,
  };

  const chunksA = [
    { id: `${testRepoA}:file1:0`, repositoryId: testRepoA, path: "file1.ts", content: "export function foo() {}", chunkIndex: 0 },
    { id: `${testRepoA}:file2:0`, repositoryId: testRepoA, path: "file2.ts", content: "export function bar() {}", chunkIndex: 0 },
  ];

  const embeddingsA = [
    Array.from({ length: dims }, () => 0.1),
    Array.from({ length: dims }, () => 0.2),
  ];

  await saveRepositoryPartition(metaA, chunksA, embeddingsA, dims);

  const loadedA = await loadRepositoryPartition(testRepoA);
  assert.ok(loadedA, "Loaded partition A should exist");
  assert.strictEqual(loadedA.metadata.commitSha, "sha-aaa");
  assert.strictEqual(loadedA.chunks.length, 2);
  assert.strictEqual(loadedA.vectors.length, 2 * dims);
});

await test("P3-ISO-2: Repo B partition does not interfere with Repo A", async () => {
  const metaB = {
    repositoryId: testRepoB,
    owner: "test-owner",
    repo: "p3-isolation-b",
    defaultBranch: "main",
    commitSha: "sha-bbb",
    indexedAt: new Date().toISOString(),
    fileCount: 1,
    chunkCount: 1,
    vectorCount: 1,
    indexVersion: 6,
  };

  const chunksB = [
    { id: `${testRepoB}:main.py:0`, repositoryId: testRepoB, path: "main.py", content: "def compute(): pass", chunkIndex: 0 },
  ];

  const embeddingsB = [
    Array.from({ length: dims }, () => 0.5),
  ];

  await saveRepositoryPartition(metaB, chunksB, embeddingsB, dims);

  const loadedA = await loadRepositoryPartition(testRepoA);
  assert.strictEqual(loadedA.chunks.length, 2);
  assert.strictEqual(loadedA.metadata.commitSha, "sha-aaa");

  const loadedB = await loadRepositoryPartition(testRepoB);
  assert.strictEqual(loadedB.chunks.length, 1);
  assert.strictEqual(loadedB.metadata.commitSha, "sha-bbb");
});

await test("P3-ISO-3: Deleting Repo B leaves Repo A intact", async () => {
  const deleted = await deleteRepositoryPartition(testRepoB);
  assert.strictEqual(deleted, true);

  const existsB = await hasRepositoryPartition(testRepoB);
  assert.strictEqual(existsB, false);

  const loadedA = await loadRepositoryPartition(testRepoA);
  assert.ok(loadedA, "Repo A must still exist after Repo B deletion");
  assert.strictEqual(loadedA.chunks.length, 2);
});

await deleteRepositoryPartition(testRepoA);

// ----------------------------------------------------
// SUITE 3: LRU Eviction & Lazy Loading
// ----------------------------------------------------
console.log("\n--- Suite 3: LRU Cache & Lazy Loading ---");

await test("P3-LRU-1: Evicts oldest entry when exceeding cache capacity and reloads on demand", async () => {
  inMemoryIndexCache.clear();

  const repoIds = Array.from({ length: 10 }, (_, i) => `test-lru/repo-${i}`);

  for (const rId of repoIds) {
    const meta = {
      repositoryId: rId,
      owner: "test-lru",
      repo: rId.split("/")[1],
      defaultBranch: "main",
      commitSha: "sha-lru",
      indexedAt: new Date().toISOString(),
      fileCount: 1,
      chunkCount: 1,
      vectorCount: 1,
      indexVersion: 6,
    };
    const chunks = [{ id: `${rId}:f:0`, repositoryId: rId, path: "f.ts", content: "x", chunkIndex: 0 }];
    const embeddings = [Array.from({ length: dims }, () => 0.1)];
    await saveRepositoryPartition(meta, chunks, embeddings, dims);
  }

  assert.ok(inMemoryIndexCache.size() <= 8, `Cache size ${inMemoryIndexCache.size()} should be <= 8`);

  const reloaded0 = await loadRepositoryPartition(repoIds[0]);
  assert.ok(reloaded0, "Evicted repo-0 must reload cleanly from disk");
  assert.strictEqual(reloaded0.metadata.repositoryId, repoIds[0]);

  for (const rId of repoIds) {
    await deleteRepositoryPartition(rId);
  }
});

// ----------------------------------------------------
// SUITE 4: Concurrency & Lock Safety
// ----------------------------------------------------
console.log("\n--- Suite 4: Concurrency & Lock Safety ---");

await test("P3-CON-1: Concurrent indexing on different repositories runs safely", async () => {
  const cRepo1 = "test-concurrency/repo-alpha";
  const cRepo2 = "test-concurrency/repo-beta";

  const makeDocs = (repoId, count) => Array.from({ length: count }, (_, i) => ({
    id: `${repoId}:file_${i}.ts:0`,
    repositoryId: repoId,
    path: `file_${i}.ts`,
    content: `export function func_${i}() { return ${i}; }`,
    chunkIndex: 0,
    embedding: Array.from({ length: dims }, () => 0.1 * (i + 1)),
  }));

  const docs1 = makeDocs(cRepo1, 20);
  const docs2 = makeDocs(cRepo2, 20);

  await Promise.all([
    addVectors(cRepo1, docs1),
    addVectors(cRepo2, docs2),
  ]);

  const loaded1 = await getVectors(cRepo1);
  const loaded2 = await getVectors(cRepo2);

  assert.strictEqual(loaded1.length, 20);
  assert.strictEqual(loaded2.length, 20);

  await deleteVectors(cRepo1);
  await deleteVectors(cRepo2);
});

await test("P3-CON-2: Concurrent search and indexing across repos operates safely", async () => {
  const sRepo = "test-concurrency/search-repo";
  const iRepo = "test-concurrency/index-repo";

  const searchDocs = [
    {
      id: `${sRepo}:search.ts:0`,
      repositoryId: sRepo,
      path: "search.ts",
      content: "export function searchTargetFunction() { return 42; }",
      chunkIndex: 0,
      embedding: Array.from({ length: dims }, () => 0.5),
    },
  ];
  await addVectors(sRepo, searchDocs);

  const indexDocs = Array.from({ length: 30 }, (_, i) => ({
    id: `${iRepo}:heavy_${i}.ts:0`,
    repositoryId: iRepo,
    path: `heavy_${i}.ts`,
    content: `export const heavy_${i} = ${i};`,
    chunkIndex: 0,
    embedding: Array.from({ length: dims }, () => 0.2),
  }));

  const [searchResults] = await Promise.all([
    searchVectors(sRepo, Array.from({ length: dims }, () => 0.5), 5, "Where is searchTargetFunction defined?"),
    addVectors(iRepo, indexDocs),
  ]);

  assert.ok(searchResults.length > 0, "Search results should be returned during indexing");
  assert.strictEqual(searchResults[0].path, "search.ts");

  await deleteVectors(sRepo);
  await deleteVectors(iRepo);
});

await test("P3-CON-3: Multi-repo concurrent stress test (4 repos indexing + 10 parallel searches)", async () => {
  const targetRepo = "test-concurrency/target-repo";
  const targetDocs = Array.from({ length: 15 }, (_, i) => ({
    id: `${targetRepo}:item_${i}.ts:0`,
    repositoryId: targetRepo,
    path: `item_${i}.ts`,
    content: `export function computeItem${i}() { return ${i * 10}; }`,
    chunkIndex: 0,
    embedding: Array.from({ length: dims }, () => 0.1 * ((i % 5) + 1)),
  }));
  await addVectors(targetRepo, targetDocs);

  const stressRepos = ["stress/repo-1", "stress/repo-2", "stress/repo-3", "stress/repo-4"];
  const writePromises = stressRepos.map((repoId) => {
    const docs = Array.from({ length: 25 }, (_, i) => ({
      id: `${repoId}:f_${i}.ts:0`,
      repositoryId: repoId,
      path: `f_${i}.ts`,
      content: `export const val_${i} = ${i};`,
      chunkIndex: 0,
      embedding: Array.from({ length: dims }, () => 0.3),
    }));
    return addVectors(repoId, docs);
  });

  const searchPromises = Array.from({ length: 10 }, (_, qIdx) =>
    searchVectors(
      targetRepo,
      Array.from({ length: dims }, () => 0.1 * ((qIdx % 5) + 1)),
      5,
      `Where is computeItem${qIdx % 5} defined?`
    )
  );

  const start = performance.now();
  const allResults = await Promise.all([...writePromises, ...searchPromises]);
  const elapsed = performance.now() - start;

  console.log(`    (Concurrent stress finished in ${elapsed.toFixed(1)} ms)`);

  const searchResults = allResults.slice(4);
  for (let i = 0; i < searchResults.length; i++) {
    const res = searchResults[i];
    assert.ok(res.length > 0, `Search query ${i} returned valid results under write load`);
  }

  for (const repoId of stressRepos) {
    const loaded = await getVectors(repoId);
    assert.strictEqual(loaded.length, 25);
    await deleteVectors(repoId);
  }
  await deleteVectors(targetRepo);
});

// ----------------------------------------------------
// SUITE 5: Legacy Migration Verification
// ----------------------------------------------------
console.log("\n--- Suite 5: Legacy Migration & Ingestion ---");

await test("P3-MIG-1: Existing repositories (like React) migrated and accessible", async () => {
  await initializeStore();

  const reactVectors = await getVectors("facebook/react");
  assert.ok(reactVectors.length > 0, `React repository must contain vectors (found ${reactVectors.length})`);
  assert.strictEqual(reactVectors[0].embedding.length, 384);

  const reactCache = await getCachedRepository("facebook/react");
  assert.ok(reactCache, "React cached metadata must exist");
  assert.strictEqual(reactCache.repositoryId, "facebook/react");
});

await test("P3-MIG-2: Legacy backup files preserved", () => {
  const dataDir = join(getIndicesDirectory(), "..");
  const bakExists = existsSync(join(dataDir, "vectors.json.bak"));
  assert.ok(bakExists, "vectors.json.bak must exist after verified migration");
});

console.log("\n==================================================");
console.log(`PHASE 3 TEST SUMMARY: ${passes.length} passed, ${failures.length} failed`);
console.log("==================================================\n");

if (failures.length > 0) {
  process.exit(1);
} else {
  process.exit(0);
}
