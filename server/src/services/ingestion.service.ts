import { getFileContent } from "./github.service.js";

export const ingestRepositoryFiles = async (
  owner: string,
  repo: string,
  files: any[]
) => {
  const documents = [];

  for (const file of files) {
    try {
      const response = await getFileContent(
        owner,
        repo,
        file.path
      );

      if (!response.content) {
        continue;
      }

      const content = Buffer.from(
        response.content,
        "base64"
      ).toString("utf-8");

      documents.push({
        path: file.path,
        sha: file.sha,
        size: file.size,
        content,
      });
    } catch (error) {
      console.error(
        `Failed to ingest ${file.path}:`,
        error
      );
    }
  }

  return documents;
};