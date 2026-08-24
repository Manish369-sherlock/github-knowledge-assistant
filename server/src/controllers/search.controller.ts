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

      if (!repositoryId) {
        return res.status(400).json({
          success: false,
          message:
            "repositoryId is required",
        });
      }

      if (!query) {
        return res.status(400).json({
          success: false,
          message:
            "query is required",
        });
      }

      const history: ConversationMessage[] =
        Array.isArray(conversationHistory)
          ? conversationHistory.filter(
              (message: any) =>
                message &&
                (message.role === "user" ||
                  message.role === "assistant") &&
                typeof message.content === "string"
            )
          : [];

      const results =
        await searchRepository(
          repositoryId,
          query,
          limit || 5
        );

      const answer =
        await generateRepositoryAnswer(
          query,
          results,
          history
        );

      return res.json({
        success: true,
        repositoryId,
        query,
        answer,
        resultCount: results.length,
        sources: results.map(
          (result) => ({
            path: result.path,
            chunkIndex: result.chunkIndex,
            score: result.score,
          })
        ),
      });
    } catch (error) {
      console.error(
        "Repository search error:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Failed to search repository",
        error:
          error instanceof Error
            ? error.message
            : String(error),
      });
    }
  };