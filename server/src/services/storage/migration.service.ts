import {
  readFile,
  rename,
  stat,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  loadRepositoryPartition,
  RepositoryMetadata,
  saveRepositoryPartition,
  StoredChunk,
} from "./partitioned-store.service.js";

const dataDirectory = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../data"
);

const legacyVectorsPath = join(dataDirectory, "vectors.json");
const legacyRepositoriesPath = join(dataDirectory, "repositories.json");

interface LegacyVectorDocument {
  id: string;
  repositoryId: string;
  path: string;
  content: string;
  chunkIndex: number;
  embedding: number[];
}

export interface MigrationResult {
  migratedCount: number;
  status: "no_legacy" | "already_migrated" | "migrated" | "failed";
  error?: string;
}

let migrationPromise: Promise<MigrationResult> | undefined;

/**
 * Perform safe, idempotent migration from legacy vectors.json and repositories.json
 * to the partitioned index format.
 */
export const migrateLegacyDataIfNeeded = async (): Promise<MigrationResult> => {
  if (!migrationPromise) {
    migrationPromise = (async (): Promise<MigrationResult> => {
      // 1. Check if legacy vectors.json exists
      let legacyExists = false;
      try {
        const s = await stat(legacyVectorsPath);
        legacyExists = s.isFile();
      } catch {
        legacyExists = false;
      }

      if (!legacyExists) {
        return { migratedCount: 0, status: "no_legacy" };
      }

      console.log(
        "Found legacy vectors.json. Starting validated migration to partitioned storage..."
      );

      try {
        // 2. Read and parse legacy vectors.json
        const rawVectors = await readFile(legacyVectorsPath, "utf-8");
        const parsedVectors: unknown = JSON.parse(rawVectors);

        if (!Array.isArray(parsedVectors)) {
          throw new Error("Legacy vectors.json does not contain an array");
        }

        const vectors = parsedVectors as LegacyVectorDocument[];

        // 3. Read and parse legacy repositories.json if available
        let metadataMap = new Map<string, RepositoryMetadata>();
        try {
          const rawRepos = await readFile(legacyRepositoriesPath, "utf-8");
          const parsedRepos = JSON.parse(rawRepos);
          if (Array.isArray(parsedRepos)) {
            for (const repo of parsedRepos) {
              if (repo && typeof repo.repositoryId === "string") {
                metadataMap.set(repo.repositoryId, repo);
              }
            }
          }
        } catch {
          // If repositories.json is missing or unreadable, synthesize from vectors
        }

        // 4. Group vectors by repositoryId
        const repoVectorsMap = new Map<string, LegacyVectorDocument[]>();
        for (const doc of vectors) {
          if (!doc || typeof doc.repositoryId !== "string" || !Array.isArray(doc.embedding)) {
            throw new Error(`Invalid legacy vector record: ${JSON.stringify(doc?.id)}`);
          }
          if (doc.embedding.length !== 384) {
            throw new Error(
              `Legacy vector ${doc.id} has invalid dimension ${doc.embedding.length} (expected 384)`
            );
          }
          const list = repoVectorsMap.get(doc.repositoryId) || [];
          list.push(doc);
          repoVectorsMap.set(doc.repositoryId, list);
        }

        const migratedRepos: string[] = [];

        // 5. Migrate each repository partition
        for (const [repoId, repoDocs] of repoVectorsMap.entries()) {
          const chunks: StoredChunk[] = repoDocs.map((doc) => ({
            id: doc.id,
            repositoryId: doc.repositoryId,
            path: doc.path,
            content: doc.content,
            chunkIndex: doc.chunkIndex,
          }));

          const embeddings = repoDocs.map((doc) => doc.embedding);

          const existingMeta = metadataMap.get(repoId);
          const [owner, repo] = repoId.split("/");

          const metadata: RepositoryMetadata = existingMeta ?? {
            repositoryId: repoId,
            owner: owner || "unknown",
            repo: repo || repoId,
            defaultBranch: "main",
            commitSha: "migrated",
            indexedAt: new Date().toISOString(),
            fileCount: new Set(chunks.map((c) => c.path)).size,
            chunkCount: chunks.length,
            vectorCount: embeddings.length,
            indexVersion: 6,
          };

          // Save partition
          await saveRepositoryPartition(metadata, chunks, embeddings, 384);

          // Validate partition load back from storage
          const loaded = await loadRepositoryPartition(repoId);
          if (!loaded) {
            throw new Error(`Validation failed: failed to reload partition for ${repoId}`);
          }
          if (loaded.chunks.length !== chunks.length) {
            throw new Error(
              `Validation mismatch for ${repoId}: expected ${chunks.length} chunks, loaded ${loaded.chunks.length}`
            );
          }
          if (loaded.vectors.length !== chunks.length * 384) {
            throw new Error(
              `Validation mismatch for ${repoId}: expected ${chunks.length * 384} floats, loaded ${loaded.vectors.length}`
            );
          }

          migratedRepos.push(repoId);
          console.log(
            `Successfully migrated & validated partition for ${repoId} (${chunks.length} vectors)`
          );
        }

        // 6. Only after ALL repositories have been successfully migrated and verified,
        // rename legacy files to .bak
        await rename(legacyVectorsPath, `${legacyVectorsPath}.bak`);
        console.log(`Renamed legacy vectors.json -> vectors.json.bak`);

        try {
          await rename(legacyRepositoriesPath, `${legacyRepositoriesPath}.bak`);
          console.log(`Renamed legacy repositories.json -> repositories.json.bak`);
        } catch {
          // If repositories.json did not exist, ignore
        }

        return {
          migratedCount: migratedRepos.length,
          status: "migrated",
        };
      } catch (error) {
        console.error("Migration failed:", error);
        return {
          migratedCount: 0,
          status: "failed",
          error: error instanceof Error ? error.message : String(error),
        };
      }
    })();
  }

  return migrationPromise;
};
