import {
  Request,
  Response,
} from "express";

import {
  getRepository,
  getRepositoryTree,
  getRepositoryCommitSha,
} from "../services/github.service.js";

import {
  filterRepositoryTree,
  selectRepositoryFilesWithStats,
} from "../services/repository.service.js";

import {
  ingestRepositoryDocuments,
} from "../services/ingestion.service.js";

import {
  chunkDocumentsWithStats,
  embedChunks,
} from "../services/chunking.service.js";

import {
  addVectors,
} from "../services/vector.service.js";

import {
  deleteRepositoryCache,
  getAllCachedRepositories,
  getCachedRepository,
  REPOSITORY_INDEX_VERSION,
  saveRepositoryCache,
} from "../services/repository-cache.service.js";

export const analyzeRepository = async (
  req: Request,
  res: Response
) => {
  try {
    const { repositoryUrl } = req.body;

    if (!repositoryUrl) {
      return res.status(400).json({
        success: false,
        message: "repositoryUrl is required",
      });
    }

    const url = new URL(repositoryUrl);

    if (url.hostname !== "github.com") {
      return res.status(400).json({
        success: false,
        message:
          "Only GitHub repository URLs are supported",
      });
    }

    const [owner, repo] = url.pathname
      .split("/")
      .filter(Boolean);

    if (!owner || !repo) {
      return res.status(400).json({
        success: false,
        message:
          "Invalid GitHub repository URL",
      });
    }

    // --------------------------------------------------
    // 1. Get repository information
    // --------------------------------------------------

    const repository =
      await getRepository(
        owner,
        repo
      );

    const repositoryId =
      `${owner}/${repo}`;

    // --------------------------------------------------
    // 2. Get current commit SHA
    // --------------------------------------------------

    const currentCommitSha =
      await getRepositoryCommitSha(
        owner,
        repo,
        repository.default_branch
      );

    // --------------------------------------------------
    // 3. Check cache
    // --------------------------------------------------

    const cachedRepository =
      await getCachedRepository(
        repositoryId
      );

    // --------------------------------------------------
    // 4. Repository is already indexed
    // --------------------------------------------------

    if (
      cachedRepository &&
      cachedRepository.commitSha ===
        currentCommitSha &&
      cachedRepository.indexVersion ===
        REPOSITORY_INDEX_VERSION
    ) {
      console.log(
        `Using cached repository: ${repositoryId}`
      );

      return res.json({
        success: true,
        cached: true,

        repository: {
          name: repository.name,
          fullName:
            repository.full_name,
          repositoryId,
          description:
            repository.description,
          language:
            repository.language,
          stars:
            repository.stargazers_count,
          forks:
            repository.forks_count,
          url:
            repository.html_url,
        },

        defaultBranch:
          cachedRepository.defaultBranch,

        commitSha:
          cachedRepository.commitSha,

        fileCount:
          cachedRepository.fileCount,

        chunkCount:
          cachedRepository.chunkCount,

        embeddedChunkCount:
          cachedRepository.vectorCount,

        embeddingDimensions: 384,

        vectorCount:
          cachedRepository.vectorCount,

        indexedAt:
          cachedRepository.indexedAt,

        coverage: {
          totalCandidateFiles: cachedRepository.totalCandidateFiles ?? cachedRepository.fileCount,
          indexedFiles: cachedRepository.fileCount,
          isTruncated: cachedRepository.isTruncated ?? false,
        },
      });
    }

    // --------------------------------------------------
    // 5. Repository changed
    // --------------------------------------------------

    if (cachedRepository) {
      console.log(
        `Repository changed. Re-indexing: ${repositoryId}`
      );
      console.log(
        `Old SHA: ${cachedRepository.commitSha}`
      );
      console.log(
        `New SHA: ${currentCommitSha}`
      );
    } else {
      console.log(
        `No cache found. Indexing: ${repositoryId}`
      );
    }

    // --------------------------------------------------
    // 6. Get repository tree
    // --------------------------------------------------

    const tree =
      await getRepositoryTree(
        owner,
        repo,
        repository.default_branch
      );

    // --------------------------------------------------
    // 7. Filter unnecessary files
    // --------------------------------------------------

    const filteredTree =
      filterRepositoryTree(
        tree.tree
      );

    console.log(
      `Filtered files available: ${filteredTree.length}`
    );

    // --------------------------------------------------
    // 8. Select important files with stats
    // --------------------------------------------------

    const MAX_INDEXED_FILES = 120;

    const selection =
      selectRepositoryFilesWithStats(
        filteredTree,
        MAX_INDEXED_FILES
      );

    const selectedFiles = selection.selectedFiles;

    console.log(
      `Selected ${selectedFiles.length}/${selection.totalCandidateFiles} files for indexing`
    );

    // --------------------------------------------------
    // 9. Ingest files (Tarball primary with REST fallback)
    // --------------------------------------------------

    const { documents, method: ingestionMethod } =
      await ingestRepositoryDocuments(
        owner,
        repo,
        repository.default_branch,
        selectedFiles
      );

    console.log(
      `Ingested ${documents.length} documents via ${ingestionMethod}`
    );

    // --------------------------------------------------
    // 10. Create line-aware chunks
    // --------------------------------------------------

    const chunking =
      chunkDocumentsWithStats(
        documents,
        repositoryId
      );

    const chunks = chunking.chunks;

    console.log(
      `Created ${chunks.length} line-aware chunks (truncated: ${chunking.isTruncated})`
    );

    // --------------------------------------------------
    // 11. Generate batched local embeddings
    // --------------------------------------------------

    let embeddedChunks;

    try {
      embeddedChunks =
        await embedChunks(chunks, 16);
    } catch (error) {
      console.error(
        "Local embedding process stopped:",
        error
      );
      throw error;
    }

    // --------------------------------------------------
    // 12. Store vectors
    // --------------------------------------------------

    await addVectors(
      repositoryId,
      embeddedChunks
    );

    // --------------------------------------------------
    // 13. Save cache ONLY after successful indexing
    // --------------------------------------------------

    const indexedAt =
      new Date().toISOString();

    const isTruncated = selection.isTruncated || chunking.isTruncated;

    await saveRepositoryCache({
      repositoryId,
      owner,
      repo,
      defaultBranch:
        repository.default_branch,
      commitSha:
        currentCommitSha,
      indexedAt,
      fileCount:
        documents.length,
      chunkCount:
        chunks.length,
      vectorCount:
        embeddedChunks.length,
      indexVersion:
        REPOSITORY_INDEX_VERSION,
      totalCandidateFiles:
        selection.totalCandidateFiles,
      totalGeneratedChunks:
        chunking.totalGeneratedChunks,
      isTruncated,
    });

    console.log(
      `Repository indexing completed: ${repositoryId}`
    );

    // --------------------------------------------------
    // 14. Response
    // --------------------------------------------------

    return res.json({
      success: true,
      cached: false,

      repository: {
        name: repository.name,
        fullName:
          repository.full_name,
        repositoryId,
        description:
          repository.description,
        language:
          repository.language,
        stars:
          repository.stargazers_count,
        forks:
          repository.forks_count,
        url:
          repository.html_url,
      },

      defaultBranch:
        repository.default_branch,

      commitSha:
        currentCommitSha,

      fileCount:
        documents.length,

      chunkCount:
        chunks.length,

      embeddedChunkCount:
        embeddedChunks.length,

      embeddingDimensions:
        embeddedChunks.length > 0
          ? embeddedChunks[0]
              .embedding.length
          : 0,

      vectorCount:
        embeddedChunks.length,

      indexedAt,

      coverage: {
        totalCandidateFiles: selection.totalCandidateFiles,
        indexedFiles: documents.length,
        skippedFiles: selection.skippedCount,
        totalGeneratedChunks: chunking.totalGeneratedChunks,
        indexedChunks: chunks.length,
        isTruncated,
        ingestionMethod,
      },

      files: documents.map(
        (document) => ({
          path:
            document.path,
          size:
            document.size,
        })
      ),

      chunks:
        chunks
          .slice(0, 10)
          .map((chunk) => ({
            id:
              chunk.id,
            repositoryId:
              chunk.repositoryId,
            path:
              chunk.path,
            chunkIndex:
              chunk.chunkIndex,
            contentPreview:
              chunk.content.slice(
                0,
                300
              ),
          })),
    });
  } catch (error) {
    console.error(
      "Repository analysis error:",
      error
    );

    const rawMessage =
      error instanceof Error
        ? error.message
        : String(error);

    let statusCode = 500;
    let errorCode = "INTERNAL_ANALYSIS_ERROR";
    let clientMessage = "Failed to analyze repository";

    if (rawMessage.includes("404")) {
      statusCode = 404;
      errorCode = "REPOSITORY_NOT_FOUND";
      clientMessage = "GitHub repository not found or is private";
    } else if (
      rawMessage.includes("401") ||
      rawMessage.includes("403") ||
      rawMessage.includes("require a valid GITHUB_TOKEN")
    ) {
      statusCode = 403;
      errorCode = "GITHUB_AUTH_FORBIDDEN";
      clientMessage = "GitHub access requires a valid token or permission is denied";
    } else if (
      rawMessage.includes("429") ||
      rawMessage.includes("rate limit")
    ) {
      statusCode = 429;
      errorCode = "GITHUB_RATE_LIMITED";
      clientMessage = "GitHub API rate limit exceeded. Please try again later.";
    }

    return res.status(statusCode).json({
      success: false,
      message: clientMessage,
      error: {
        code: errorCode,
        message: clientMessage,
      },
    });
  }
};

export const listRepositories = async (
  _req: Request,
  res: Response
) => {
  try {
    const repositories = await getAllCachedRepositories();
    return res.json({
      success: true,
      repositories,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Failed to list repositories",
      error: {
        code: "LIST_REPOSITORIES_ERROR",
        message: "Failed to list repositories",
      },
    });
  }
};

export const deleteRepository = async (
  req: Request,
  res: Response
) => {
  try {
    const { owner, repo } = req.params;
    if (!owner || !repo) {
      return res.status(400).json({
        success: false,
        message: "owner and repo parameters are required",
        error: {
          code: "BAD_REQUEST",
          message: "owner and repo parameters are required",
        },
      });
    }

    const repositoryId = `${owner}/${repo}`;
    const deleted = await deleteRepositoryCache(repositoryId);

    if (!deleted) {
      return res.status(404).json({
        success: false,
        message: `Repository ${repositoryId} not found in index`,
        error: {
          code: "REPOSITORY_NOT_FOUND",
          message: `Repository ${repositoryId} not found in index`,
        },
      });
    }

    return res.json({
      success: true,
      repositoryId,
      deleted,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Failed to delete repository",
      error: {
        code: "DELETE_REPOSITORY_ERROR",
        message: "Failed to delete repository",
      },
    });
  }
};