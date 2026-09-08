import { gunzipSync } from "node:zlib";
import { getFileContent, getRepositoryTarball } from "./github.service.js";
import type { Document } from "./chunking.service.js";

/**
 * Parse an in-memory tar archive buffer into a Map of normalized path -> content.
 */
export const parseTarballArchive = (
  tarBuffer: Buffer,
  targetPaths: string[]
): Map<string, string> => {
  const targetMap = new Map<string, string>();
  for (const path of targetPaths) {
    targetMap.set(path.toLowerCase(), path);
  }

  const extracted = new Map<string, string>();
  let offset = 0;
  let longName: string | null = null;

  while (offset + 512 <= tarBuffer.length) {
    const header = tarBuffer.subarray(offset, offset + 512);

    // End of archive marked by 512-byte zero block
    if (header.every((b) => b === 0)) {
      break;
    }

    // Read file name
    let rawName =
      longName ||
      header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    longName = null;

    // Read size (octal)
    const sizeStr = header
      .subarray(124, 136)
      .toString("utf8")
      .replace(/\0.*$/, "")
      .trim();
    const size = sizeStr ? parseInt(sizeStr, 8) : 0;

    const typeFlag = String.fromCharCode(header[156]);
    offset += 512;

    // GNU long filename
    if (typeFlag === "L") {
      longName = tarBuffer
        .subarray(offset, offset + size)
        .toString("utf8")
        .replace(/\0.*$/, "");
      offset += Math.ceil(size / 512) * 512;
      continue;
    }

    // Regular file
    if ((typeFlag === "0" || typeFlag === "\0" || typeFlag === "") && size > 0) {
      // Strip root folder name (e.g. owner-repo-sha/path/to/file.ts -> path/to/file.ts)
      const slashIdx = rawName.indexOf("/");
      const relativePath = slashIdx !== -1 ? rawName.slice(slashIdx + 1) : rawName;
      const normalizedPath = relativePath.toLowerCase();

      if (targetMap.has(normalizedPath)) {
        const canonicalPath = targetMap.get(normalizedPath)!;
        const fileContent = tarBuffer
          .subarray(offset, offset + size)
          .toString("utf8");
        extracted.set(canonicalPath, fileContent);
      }
    }

    offset += Math.ceil(size / 512) * 512;
  }

  return extracted;
};

/**
 * Ingest files concurrently using REST API with concurrency limit.
 */
export const ingestRepositoryFiles = async (
  owner: string,
  repo: string,
  files: any[],
  concurrency = 8
): Promise<Document[]> => {
  const documents: Document[] = [];

  for (let i = 0; i < files.length; i += concurrency) {
    const batch = files.slice(i, i + concurrency);

    const batchResults = await Promise.all(
      batch.map(async (file) => {
        try {
          const response = await getFileContent(owner, repo, file.path);
          if (!response.content) return null;

          const content = Buffer.from(response.content, "base64").toString("utf-8");
          return {
            path: file.path,
            sha: file.sha || "",
            size: file.size || content.length,
            content,
          };
        } catch (error) {
          console.error(`Failed to ingest ${file.path}:`, error);
          return null;
        }
      })
    );

    for (const doc of batchResults) {
      if (doc) {
        documents.push(doc);
      }
    }
  }

  return documents;
};

/**
 * Primary repository ingestion path: downloads streaming tarball and extracts selected files.
 * Automatically falls back to concurrent REST if tarball fails.
 */
export const ingestRepositoryDocuments = async (
  owner: string,
  repo: string,
  ref: string,
  selectedFiles: any[]
): Promise<{ documents: Document[]; method: "tarball" | "rest" }> => {
  const targetPaths = selectedFiles.map((f) => f.path);

  // Strategy 1: Ingest via single streaming tarball archive
  try {
    console.log(`Attempting archive tarball ingestion for ${owner}/${repo}@${ref}...`);
    const gzipBuffer = await getRepositoryTarball(owner, repo, ref);
    const tarBuffer = gunzipSync(gzipBuffer);

    const fileMap = parseTarballArchive(tarBuffer, targetPaths);
    const documents: Document[] = [];

    for (const file of selectedFiles) {
      const content = fileMap.get(file.path);
      if (content !== undefined) {
        documents.push({
          path: file.path,
          sha: file.sha || "",
          size: file.size || content.length,
          content,
        });
      }
    }

    if (documents.length > 0) {
      console.log(
        `Tarball ingestion succeeded: extracted ${documents.length}/${selectedFiles.length} files.`
      );
      return { documents, method: "tarball" };
    }
    console.warn("Tarball extraction returned 0 matching files, falling back to REST...");
  } catch (error) {
    console.warn(
      `Tarball ingestion failed (${error instanceof Error ? error.message : error}), falling back to REST...`
    );
  }

  // Strategy 2: Fallback to concurrent REST file fetching
  const documents = await ingestRepositoryFiles(owner, repo, selectedFiles, 8);
  return { documents, method: "rest" };
};