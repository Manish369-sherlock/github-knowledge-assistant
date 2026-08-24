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
  saveRepositoryCache,
} from "../services/repository-cache.service.js";

export const analyzeRepository =
  async (
    req: Request,
    res: Response
  ) => {
    try {
      const { repositoryUrl } =
        req.body;

      if (!repositoryUrl) {
        return res.status(400).json({
          success: false,
          message:
            "repositoryUrl is required",
        });
      }

      const url =
        new URL(repositoryUrl);

      if (
        url.hostname !==
        "github.com"
      ) {
        return res.status(400).json({
          success: false,
          message:
            "Only GitHub repository URLs are supported",
        });
      }

      const [owner, repo] =
        url.pathname
          .split("/")
          .filter(Boolean);

      if (!owner || !repo) {
        return res.status(400).json({
          success: false,
          message:
            "Invalid GitHub repository URL",
        });
      }

      // 1. Get repository information
      const repository =
        await getRepository(
          owner,
          repo
        );

      // 2. Create consistent repository ID
      const repositoryId =
        `${owner}/${repo}`;

      // 3. Get current GitHub commit SHA
      const currentCommitSha =
        await getRepositoryCommitSha(
          owner,
          repo,
          repository.default_branch
        );

      // 4. Check existing cache
      const cachedRepository =
        await getCachedRepository(
          repositoryId
        );

      // 5. Use cache only if commit is unchanged
      if (
        cachedRepository &&
        cachedRepository.commitSha ===
          currentCommitSha
      ) {
        console.log(
          `Using cached repository: ${repositoryId}`
        );

        return res.json({
          success: true,
          cached: true,

          repository: {
            name:
              repository.name,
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

          embeddingDimensions:
            3072,

          vectorCount:
            cachedRepository.vectorCount,

          indexedAt:
            cachedRepository.indexedAt,
        });
      }

      // Cache is missing OR repository changed.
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

      // 6. Get repository tree
      const tree =
        await getRepositoryTree(
          owner,
          repo,
          repository.default_branch
        );

      // 7. Filter unnecessary files
      const filteredTree =
        filterRepositoryTree(
          tree.tree
        );

      // 8. Select important files
      const selectedFiles =
        selectRepositoryFiles(
          filteredTree,
          50
        );

      // 9. Download files
      const documents =
        await ingestRepositoryFiles(
          owner,
          repo,
          selectedFiles
        );

      // 10. Split documents
      const chunks =
        chunkDocuments(
          documents,
          repositoryId
        );

      // 11. Generate embeddings
      const embeddedChunks =
        await embedChunks(
          chunks
        );

      // 12. Store vectors
      await addVectors(
        repositoryId,
        embeddedChunks
      );

      // 13. Save updated cache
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
      });

      return res.json({
        success: true,
        cached: false,

        repository: {
          name:
            repository.name,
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

        files:
          documents.map(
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

      return res.status(500).json({
        success: false,
        message:
          "Failed to analyze repository",
        error:
          error instanceof Error
            ? error.message
            : String(error),
      });
    }
  };