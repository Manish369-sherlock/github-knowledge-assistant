import {
  Request,
  Response,
} from "express";

import {
  searchRepository,
} from "../services/search.service.js";

import {
  generateRepositoryAnswer,
} from "../services/answer.service.js";

interface ConversationMessage {
  role: "user" | "assistant";
  content: string;
}

export const searchRepositoryController =
  async (
    req: Request,
    res: Response
  ) => {
    try {
      const {
        repositoryId,
        query,
        limit,
        conversationHistory,
      } = req.body;

      // --------------------------------------------------
      // Validate request
      // --------------------------------------------------

      if (
        typeof repositoryId !==
          "string" ||
        !repositoryId.trim()
      ) {
        return res.status(400).json({
          success: false,
          message:
            "repositoryId is required",
        });
      }

      if (
        typeof query !== "string" ||
        !query.trim()
      ) {
        return res.status(400).json({
          success: false,
          message:
            "query is required",
        });
      }

      // --------------------------------------------------
      // Validate conversation history
      // --------------------------------------------------

      const history: ConversationMessage[] =
        Array.isArray(
          conversationHistory
        )
          ? conversationHistory.filter(
              (message: any) =>
                message &&
                (
                  message.role ===
                    "user" ||
                  message.role ===
                    "assistant"
                ) &&
                typeof message.content ===
                  "string"
            )
          : [];

      // --------------------------------------------------
      // FINAL AUTHORITATIVE CONTEXT
      // --------------------------------------------------
      //
      // searchRepository performs:
      //
      // query
      //   ↓
      // embedding
      //   ↓
      // semantic + query-aware search
      //   ↓
      // neighbor expansion
      //   ↓
      // deduplication
      //   ↓
      // relevance ranking
      //   ↓
      // bounded final context
      //
      // This exact array is used by BOTH:
      //
      // 1. Answer generation
      // 2. API sources
      //
      // There is no second retrieval step.
      // --------------------------------------------------

      const finalContext =
        await searchRepository(
          repositoryId,
          query,
          limit || 5,
          history
        );

      // --------------------------------------------------
      // Generate answer from FINAL CONTEXT
      // --------------------------------------------------

      const answer =
        await generateRepositoryAnswer(
          query,
          finalContext,
          history
        );

      // --------------------------------------------------
      // Sources from EXACT SAME CONTEXT
      // --------------------------------------------------

      const sources =
        finalContext.map(
          (result) => ({
            path: result.path,
            chunkIndex:
              result.chunkIndex,
            score: result.score,
            sourceScore:
              result.sourceScore,
            similarity:
              result.similarity ?? result.sourceScore,
            isPrimary:
              result.isPrimary,
          })
        );

      // --------------------------------------------------
      // Response
      // --------------------------------------------------

      return res.json({
        success: true,
        repositoryId,
        query,
        answer,
        resultCount:
          finalContext.length,
        sources,
      });
    } catch (error) {
      console.error(
        "Repository search error:",
        error
      );

      return res.status(500).json({
        success: false,
        message: "Failed to search repository",
        error: {
          code: "SEARCH_ERROR",
          message:
            error instanceof Error
              ? error.message
              : "Failed to search repository",
        },
      });
    }
  };