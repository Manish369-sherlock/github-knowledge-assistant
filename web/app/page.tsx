"use client";

import { FormEvent, useState } from "react";

const API_URL = "http://localhost:4000/api";

interface RepositoryInfo {
  name: string;
  fullName: string;
  repositoryId: string;
  description: string | null;
  language: string | null;
  stars: number;
  forks: number;
  url: string;
}

interface AnalyzeResponse {
  success: boolean;
  cached: boolean;
  repository: RepositoryInfo;
  defaultBranch: string;
  fileCount: number;
  chunkCount: number;
  embeddedChunkCount: number;
  embeddingDimensions: number;
  vectorCount: number;
  indexedAt?: string;
  commitSha?: string;
}

interface Source {
  path: string;
  chunkIndex: number;
  score: number;
}

interface SearchResponse {
  success: boolean;
  repositoryId: string;
  query: string;
  answer: string;
  resultCount: number;
  sources: Source[];
}

interface ConversationMessage {
  role: "user" | "assistant";
  content: string;
}

export default function Home() {
  const [repositoryUrl, setRepositoryUrl] = useState(
    "https://github.com/facebook/react"
  );

  const [repository, setRepository] =
    useState<AnalyzeResponse | null>(null);

  const [question, setQuestion] = useState("");

  const [searchResult, setSearchResult] =
    useState<SearchResponse | null>(null);

  const [conversationHistory, setConversationHistory] =
    useState<ConversationMessage[]>([]);

  const [analyzing, setAnalyzing] = useState(false);
  const [asking, setAsking] = useState(false);

  const [error, setError] = useState("");

  const analyzeRepository = async (
    event: FormEvent<HTMLFormElement>
  ) => {
    event.preventDefault();

    setError("");
    setSearchResult(null);
    setConversationHistory([]);

    if (!repositoryUrl.trim()) {
      setError("Please enter a GitHub repository URL.");
      return;
    }

    setAnalyzing(true);

    try {
      const response = await fetch(
        `${API_URL}/repositories/analyze`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            repositoryUrl: repositoryUrl.trim(),
          }),
        }
      );

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(
          data.message || "Failed to analyze repository."
        );
      }

      setRepository(data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to analyze repository."
      );

      setRepository(null);
    } finally {
      setAnalyzing(false);
    }
  };

  const askQuestion = async (
    event: FormEvent<HTMLFormElement>
  ) => {
    event.preventDefault();

    setError("");
    setSearchResult(null);

    if (!repository) {
      setError("Analyze a repository first.");
      return;
    }

    if (!question.trim()) {
      setError("Please enter a question.");
      return;
    }

    const currentQuestion = question.trim();

    setAsking(true);

    try {
      const response = await fetch(
        `${API_URL}/repositories/search`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            repositoryId:
              repository.repository.repositoryId,
            query: currentQuestion,
            limit: 5,
            conversationHistory,
          }),
        }
      );

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(
          data.message || "Failed to search repository."
        );
      }

      setSearchResult(data);

      setConversationHistory((previous) => [
        ...previous,
        {
          role: "user",
          content: currentQuestion,
        },
        {
          role: "assistant",
          content: data.answer,
        },
      ]);

      setQuestion("");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to search repository."
      );
    } finally {
      setAsking(false);
    }
  };

  return (
    <main className="min-h-screen bg-[#0b1020] text-white">
      <div className="mx-auto max-w-6xl px-6 py-10">

        {/* Header */}
        <header className="mb-10">
          <div className="mb-3 inline-flex rounded-full border border-blue-400/30 bg-blue-400/10 px-4 py-1 text-sm text-blue-300">
            AI-Powered Repository Assistant
          </div>

          <h1 className="text-4xl font-bold tracking-tight sm:text-5xl">
            GitHub Knowledge Assistant
          </h1>

          <p className="mt-4 max-w-2xl text-lg text-slate-400">
            Connect a GitHub repository, index its codebase, and
            ask questions using local semantic search and
            repository-grounded answers.
          </p>
        </header>

        {/* Repository input */}
        <section className="rounded-2xl border border-white/10 bg-white/[0.04] p-6 shadow-2xl">
          <div className="mb-5">
            <h2 className="text-xl font-semibold">
              Analyze Repository
            </h2>

            <p className="mt-1 text-sm text-slate-400">
              Enter a public GitHub repository URL.
            </p>
          </div>

          <form
            onSubmit={analyzeRepository}
            className="flex flex-col gap-3 sm:flex-row"
          >
            <input
              value={repositoryUrl}
              onChange={(event) =>
                setRepositoryUrl(event.target.value)
              }
              placeholder="https://github.com/facebook/react"
              className="flex-1 rounded-xl border border-white/10 bg-black/30 px-4 py-3 text-white outline-none transition focus:border-blue-400"
            />

            <button
              type="submit"
              disabled={analyzing}
              className="rounded-xl bg-blue-600 px-6 py-3 font-semibold transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {analyzing
                ? "Analyzing..."
                : "Analyze Repository"}
            </button>
          </form>

          {error && (
            <div className="mt-4 rounded-xl border border-red-400/20 bg-red-400/10 px-4 py-3 text-sm text-red-300">
              {error}
            </div>
          )}
        </section>

        {/* Repository information */}
        {repository && (
          <section className="mt-6 rounded-2xl border border-white/10 bg-white/[0.04] p-6">
            <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-3">
                  <h2 className="text-2xl font-bold">
                    {repository.repository.name}
                  </h2>

                  <span
                    className={`rounded-full px-3 py-1 text-xs font-semibold ${
                      repository.cached
                        ? "bg-amber-400/10 text-amber-300"
                        : "bg-emerald-400/10 text-emerald-300"
                    }`}
                  >
                    {repository.cached
                      ? "Cached"
                      : "Indexed"}
                  </span>
                </div>

                <p className="mt-2 text-slate-400">
                  {repository.repository.description ||
                    "No repository description available."}
                </p>

                <p className="mt-3 font-mono text-xs text-slate-500">
                  {repository.repository.repositoryId}
                </p>
              </div>

              <a
                href={repository.repository.url}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-lg border border-white/10 px-4 py-2 text-sm text-slate-300 transition hover:bg-white/5"
              >
                Open GitHub →
              </a>
            </div>

            {/* Statistics */}
            <div className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-4">
              <StatCard
                label="Files"
                value={repository.fileCount}
              />

              <StatCard
                label="Chunks"
                value={repository.chunkCount}
              />

              <StatCard
                label="Vectors"
                value={repository.vectorCount}
              />

              <StatCard
                label="Embedding"
                value={repository.embeddingDimensions}
              />
            </div>

            <div className="mt-5 grid gap-3 text-sm text-slate-400 md:grid-cols-3">
              <div>
                <span className="text-slate-500">
                  Branch
                </span>

                <p className="mt-1 font-medium text-slate-200">
                  {repository.defaultBranch}
                </p>
              </div>

              <div>
                <span className="text-slate-500">
                  Language
                </span>

                <p className="mt-1 font-medium text-slate-200">
                  {repository.repository.language ||
                    "Unknown"}
                </p>
              </div>

              <div>
                <span className="text-slate-500">
                  Status
                </span>

                <p className="mt-1 font-medium text-emerald-300">
                  {repository.cached
                    ? "Loaded from cache"
                    : "Successfully indexed"}
                </p>
              </div>
            </div>

            {repository.commitSha && (
              <div className="mt-5 rounded-xl bg-black/20 p-4">
                <p className="text-xs text-slate-500">
                  Indexed commit
                </p>

                <p className="mt-1 break-all font-mono text-xs text-slate-300">
                  {repository.commitSha}
                </p>
              </div>
            )}
          </section>
        )}

        {/* Chat */}
        {repository && (
          <section className="mt-6 rounded-2xl border border-white/10 bg-white/[0.04] p-6">
            <div className="mb-5">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-xl font-semibold">
                    Ask About the Repository
                  </h2>

                  <p className="mt-1 text-sm text-slate-400">
                    Ask questions about the indexed codebase.
                  </p>
                </div>

                {conversationHistory.length > 0 && (
                  <span className="rounded-full bg-blue-400/10 px-3 py-1 text-xs text-blue-300">
                    Conversation active
                  </span>
                )}
              </div>
            </div>

            <form
              onSubmit={askQuestion}
              className="flex flex-col gap-3 sm:flex-row"
            >
              <input
                value={question}
                onChange={(event) =>
                  setQuestion(event.target.value)
                }
                placeholder="What is React?"
                className="flex-1 rounded-xl border border-white/10 bg-black/30 px-4 py-3 text-white outline-none transition focus:border-blue-400"
              />

              <button
                type="submit"
                disabled={asking}
                className="rounded-xl bg-emerald-600 px-6 py-3 font-semibold transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {asking ? "Thinking..." : "Ask"}
              </button>
            </form>

            {/* Conversation history */}
            {conversationHistory.length > 0 && (
              <div className="mt-6 space-y-3">
                <h3 className="font-semibold">
                  Conversation
                </h3>

                <div className="space-y-3">
                  {conversationHistory.map(
                    (message, index) => (
                      <div
                        key={`${message.role}-${index}`}
                        className={`rounded-xl border p-4 ${
                          message.role === "user"
                            ? "border-blue-400/20 bg-blue-400/5"
                            : "border-white/10 bg-black/20"
                        }`}
                      >
                        <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-slate-500">
                          {message.role === "user"
                            ? "You"
                            : "Assistant"}
                        </p>

                        <p className="whitespace-pre-wrap text-sm leading-7 text-slate-200">
                          {message.content}
                        </p>
                      </div>
                    )
                  )}
                </div>
              </div>
            )}

            {/* Latest Answer */}
            {searchResult && (
              <div className="mt-6 space-y-5">
                <div className="rounded-2xl border border-white/10 bg-black/20 p-6">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="font-semibold">
                      Latest Answer
                    </h3>

                    <span className="text-xs text-slate-500">
                      {searchResult.resultCount} sources
                    </span>
                  </div>

                  <div className="whitespace-pre-wrap text-sm leading-7 text-slate-200">
                    {searchResult.answer}
                  </div>
                </div>

                {/* Sources */}
                <div>
                  <h3 className="mb-3 font-semibold">
                    Sources
                  </h3>

                  <div className="space-y-2">
                    {searchResult.sources.map(
                      (source, index) => (
                        <div
                          key={`${source.path}-${source.chunkIndex}-${index}`}
                          className="flex flex-col gap-2 rounded-xl border border-white/10 bg-black/20 p-4 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div>
                            <p className="break-all font-mono text-sm text-blue-300">
                              {source.path}
                            </p>

                            <p className="mt-1 text-xs text-slate-500">
                              Chunk {source.chunkIndex}
                            </p>
                          </div>

                          <div className="text-sm text-slate-400">
                            Similarity:{" "}
                            <span className="font-semibold text-slate-200">
                              {source.score.toFixed(4)}
                            </span>
                          </div>
                        </div>
                      )
                    )}
                  </div>
                </div>
              </div>
            )}
          </section>
        )}

        {/* Empty state */}
        {!repository && !analyzing && (
          <section className="mt-6 rounded-2xl border border-dashed border-white/10 p-12 text-center">
            <div className="text-5xl">⌘</div>

            <h2 className="mt-4 text-xl font-semibold">
              Your repository workspace
            </h2>

            <p className="mx-auto mt-2 max-w-md text-sm text-slate-500">
              Analyze a GitHub repository above to create
              its searchable knowledge base.
            </p>
          </section>
        )}
      </div>
    </main>
  );
}

function StatCard({
  label,
  value,
}: {
  label: string;
  value: number;
}) {
  return (
    <div className="rounded-xl border border-white/10 bg-black/20 p-4">
      <p className="text-xs uppercase tracking-wider text-slate-500">
        {label}
      </p>

      <p className="mt-2 text-2xl font-bold text-white">
        {value.toLocaleString()}
      </p>
    </div>
  );
}
