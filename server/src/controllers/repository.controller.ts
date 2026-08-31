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
  selectRepositoryFiles,
} from "../services/repository.service.js";

import {
  ingestRepositoryFiles,
} from "../services/ingestion.service.js";

import {
  chunkDocuments,
  embedChunks,
} from "../services/chunking.service.js";

import {
  addVectors,
} from "../services/vector.service.js";

import {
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

        /*
         * all-MiniLM-L6-v2 produces
         * 384-dimensional embeddings.
         */
        embeddingDimensions: 384,

        vectorCount:
          cachedRepository.vectorCount,

        indexedAt:
          cachedRepository.indexedAt,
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
    // 8. Select important files
    // --------------------------------------------------

    /*
     * Local embeddings are being used, so this limit
     * is no longer required for Gemini quota protection.
     *
     * Keep the file limit as a resource-safety measure.
     */
    const MAX_INDEXED_FILES = 80;

    const selectedFiles =
      selectRepositoryFiles(
        filteredTree,
        MAX_INDEXED_FILES
      );

    console.log(
      `Selected ${selectedFiles.length} files for indexing`
    );

    // --------------------------------------------------
    // 9. Download files
    // --------------------------------------------------

    const documents =
      await ingestRepositoryFiles(
        owner,
        repo,
        selectedFiles
      );

    console.log(
      `Downloaded ${documents.length} documents`
    );

    // --------------------------------------------------
    // 10. Create chunks
    // --------------------------------------------------

    const chunks =
      chunkDocuments(
        documents,
        repositoryId
      );

    console.log(
      `Created ${chunks.length} chunks`
    );

    // --------------------------------------------------
    // 11. Generate LOCAL embeddings
    // --------------------------------------------------

    let embeddedChunks;

    try {
      embeddedChunks =
        await embedChunks(chunks);
    } catch (error) {
      console.error(
        "Local embedding process stopped:",
        error
      );

      /*
       * Do NOT update repository cache
       * if embedding fails.
       */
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

      /*
       * Determine the actual dimension
       * instead of hardcoding it.
       */
      embeddingDimensions:
        embeddedChunks.length > 0
          ? embeddedChunks[0]
              .embedding.length
          : 0,

      vectorCount:
        embeddedChunks.length,

      indexedAt,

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

    const message =
      error instanceof Error
        ? error.message
        : String(error);

    // --------------------------------------------------
    // General error
    // --------------------------------------------------

    return res.status(500).json({
      success: false,
      message:
        "Failed to analyze repository",
      error: message,
    });
  }
};