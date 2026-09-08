"use client";

import { FormEvent, useState } from "react";
import { MarkdownViewer } from "./components/MarkdownViewer";

const API_URL =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000/api";

// ─── Type Definitions ─────────────────────────────────────────────────────────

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

interface CoverageInfo {
  totalCandidateFiles: number;
  indexedFiles: number;
  skippedFiles: number;
  totalGeneratedChunks: number;
  indexedChunks: number;
  isTruncated: boolean;
  ingestionMethod?: string;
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
  coverage?: CoverageInfo;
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

// ─── Sample questions per repository ─────────────────────────────────────────

const SAMPLE_QUESTIONS = [
  "What is the main entry point of this repository?",
  "How is error handling implemented?",
  "Explain the key data structures used.",
  "What design patterns are used in this codebase?",
];

// ─── Main Component ───────────────────────────────────────────────────────────

export default function Home() {
  const [repositoryUrl, setRepositoryUrl] = useState(
    "https://github.com/facebook/react"
  );

  const [repository, setRepository] = useState<AnalyzeResponse | null>(null);
  const [question, setQuestion] = useState("");
  const [searchResult, setSearchResult] = useState<SearchResponse | null>(null);
  const [conversationHistory, setConversationHistory] = useState<ConversationMessage[]>([]);

  const [analyzing, setAnalyzing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState("");
  const [lastFailedQuestion, setLastFailedQuestion] = useState("");

  // ── Analyze Repository ────────────────────────────────────────────────────

  const analyzeRepository = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    setError("");
    setSearchResult(null);
    setConversationHistory([]);
    setLastFailedQuestion("");

    if (!repositoryUrl.trim()) {
      setError("Please enter a GitHub repository URL.");
      return;
    }

    setAnalyzing(true);

    try {
      const response = await fetch(`${API_URL}/repositories/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repositoryUrl: repositoryUrl.trim() }),
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(data.message || "Failed to analyze repository.");
      }

      setRepository(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to analyze repository.");
      setRepository(null);
    } finally {
      setAnalyzing(false);
    }
  };

  // ── Ask Question ──────────────────────────────────────────────────────────

  const askQuestion = async (
    event: FormEvent<HTMLFormElement> | null,
    overrideQuestion?: string
  ) => {
    if (event) event.preventDefault();

    setError("");
    setSearchResult(null);
    setLastFailedQuestion("");

    if (!repository) {
      setError("Analyze a repository first.");
      return;
    }

    const currentQuestion = (overrideQuestion ?? question).trim();
    if (!currentQuestion) {
      setError("Please enter a question.");
      return;
    }

    setAsking(true);

    try {
      const response = await fetch(`${API_URL}/repositories/search`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repositoryId: repository.repository.repositoryId,
          query: currentQuestion,
          limit: 5,
          conversationHistory,
        }),
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(data.message || "Failed to search repository.");
      }

      setSearchResult(data);

      setConversationHistory((prev) => [
        ...prev,
        { role: "user", content: currentQuestion },
        { role: "assistant", content: data.answer },
      ]);

      setQuestion("");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to search repository.";
      setError(msg);
      setLastFailedQuestion(currentQuestion);
    } finally {
      setAsking(false);
    }
  };

  // ── Clear Conversation ────────────────────────────────────────────────────

  const clearConversation = () => {
    setConversationHistory([]);
    setSearchResult(null);
    setError("");
    setQuestion("");
    setLastFailedQuestion("");
  };

  // ── Retry last failed question ────────────────────────────────────────────

  const retryLastQuestion = () => {
    if (lastFailedQuestion) {
      setQuestion(lastFailedQuestion);
      askQuestion(null, lastFailedQuestion);
    }
  };

  // ── Sample question click ─────────────────────────────────────────────────

  const useSampleQuestion = (q: string) => {
    setQuestion(q);
  };

  // ─── Render ───────────────────────────────────────────────────────────────

  return (
    <main className="min-h-screen bg-[#0b1020] text-white" aria-label="GitHub Knowledge Assistant">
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
            Connect a GitHub repository, index its codebase, and ask questions
            using local semantic search and repository-grounded answers.
          </p>
        </header>

        {/* Repository input */}
        <section
          className="rounded-2xl border border-white/10 bg-white/[0.04] p-6 shadow-2xl"
          aria-labelledby="analyze-heading"
        >
          <div className="mb-5">
            <h2 id="analyze-heading" className="text-xl font-semibold">
              Analyze Repository
            </h2>
            <p className="mt-1 text-sm text-slate-400">
              Enter a public GitHub repository URL.
            </p>
          </div>

          <form
            onSubmit={analyzeRepository}
            className="flex flex-col gap-3 sm:flex-row"
            aria-label="Repository analysis form"
          >
            <input
              value={repositoryUrl}
              onChange={(e) => setRepositoryUrl(e.target.value)}
              placeholder="https://github.com/facebook/react"
              aria-label="GitHub repository URL"
              className="flex-1 rounded-xl border border-white/10 bg-black/30 px-4 py-3 text-white outline-none transition focus:border-blue-400 focus:ring-1 focus:ring-blue-400/40"
            />

            <button
              type="submit"
              disabled={analyzing}
              aria-busy={analyzing}
              className="rounded-xl bg-blue-600 px-6 py-3 font-semibold transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {analyzing ? (
                <span className="inline-flex items-center gap-2">
                  <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" aria-hidden="true" />
                  Analyzing…
                </span>
              ) : (
                "Analyze Repository"
              )}
            </button>
          </form>

          {/* Error state */}
          {error && !asking && (
            <div
              role="alert"
              className="mt-4 flex flex-col gap-3 rounded-xl border border-red-400/20 bg-red-400/10 px-4 py-3 text-sm text-red-300"
            >
              <span>{error}</span>
              {lastFailedQuestion && (
                <button
                  type="button"
                  onClick={retryLastQuestion}
                  className="self-start rounded-lg border border-red-400/30 bg-red-400/10 px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-400/20 transition"
                  aria-label="Retry the last failed question"
                >
                  Retry question
                </button>
              )}
            </div>
          )}
        </section>

        {/* Loading state for analysis */}
        {analyzing && (
          <section
            aria-live="polite"
            aria-label="Analyzing repository"
            className="mt-6 rounded-2xl border border-white/10 bg-white/[0.04] p-8 text-center"
          >
            <div className="mx-auto h-10 w-10 animate-spin rounded-full border-4 border-blue-400/20 border-t-blue-400" aria-hidden="true" />
            <p className="mt-4 text-slate-400">
              Indexing repository… this may take a moment for large repositories.
            </p>
          </section>
        )}

        {/* Repository information */}
        {repository && (
          <section
            className="mt-6 rounded-2xl border border-white/10 bg-white/[0.04] p-6"
            aria-labelledby="repo-info-heading"
          >
            <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-3">
                  <h2 id="repo-info-heading" className="text-2xl font-bold">
                    {repository.repository.name}
                  </h2>

                  <span
                    className={`rounded-full px-3 py-1 text-xs font-semibold ${
                      repository.cached
                        ? "bg-amber-400/10 text-amber-300"
                        : "bg-emerald-400/10 text-emerald-300"
                    }`}
                  >
                    {repository.cached ? "Cached" : "Indexed"}
                  </span>
                </div>

                <p className="mt-2 text-slate-400">
                  {repository.repository.description || "No repository description available."}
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
                aria-label={`Open ${repository.repository.name} on GitHub`}
              >
                Open GitHub →
              </a>
            </div>

            {/* Statistics */}
            <div className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-4">
              <StatCard label="Files" value={repository.fileCount} />
              <StatCard label="Chunks" value={repository.chunkCount} />
              <StatCard label="Vectors" value={repository.vectorCount} />
              <StatCard label="Embedding Dim" value={repository.embeddingDimensions} />
            </div>

            {/* Extra details */}
            <div className="mt-5 grid gap-3 text-sm text-slate-400 md:grid-cols-3">
              <div>
                <span className="text-slate-500">Branch</span>
                <p className="mt-1 font-medium text-slate-200">{repository.defaultBranch}</p>
              </div>
              <div>
                <span className="text-slate-500">Language</span>
                <p className="mt-1 font-medium text-slate-200">
                  {repository.repository.language || "Unknown"}
                </p>
              </div>
              <div>
                <span className="text-slate-500">Status</span>
                <p className="mt-1 font-medium text-emerald-300">
                  {repository.cached ? "Loaded from cache" : "Successfully indexed"}
                </p>
              </div>
            </div>

            {/* Coverage / Indexing status */}
            {repository.coverage && (
              <div className="mt-5 rounded-xl border border-white/10 bg-black/20 p-4">
                <div className="mb-2 flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-300">Indexing Coverage</h3>
                  {repository.coverage.ingestionMethod && (
                    <span className="rounded-full bg-white/5 px-2 py-0.5 font-mono text-xs text-slate-500 border border-white/10">
                      {repository.coverage.ingestionMethod}
                    </span>
                  )}
                </div>

                {repository.coverage.isTruncated && (
                  <div
                    role="alert"
                    className="mb-3 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs text-amber-300"
                  >
                    ⚠ Only part of this repository was indexed — it exceeded the file or chunk budget. Answers may not cover all files.
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3 text-xs text-slate-400 sm:grid-cols-3">
                  <div>
                    <span className="text-slate-500">Candidate files</span>
                    <p className="mt-0.5 font-medium text-slate-200">
                      {repository.coverage.totalCandidateFiles.toLocaleString()}
                    </p>
                  </div>
                  <div>
                    <span className="text-slate-500">Indexed files</span>
                    <p className="mt-0.5 font-medium text-slate-200">
                      {repository.coverage.indexedFiles.toLocaleString()}
                    </p>
                  </div>
                  <div>
                    <span className="text-slate-500">Skipped files</span>
                    <p className="mt-0.5 font-medium text-slate-200">
                      {repository.coverage.skippedFiles.toLocaleString()}
                    </p>
                  </div>
                  <div>
                    <span className="text-slate-500">Generated chunks</span>
                    <p className="mt-0.5 font-medium text-slate-200">
                      {repository.coverage.totalGeneratedChunks.toLocaleString()}
                    </p>
                  </div>
                  <div>
                    <span className="text-slate-500">Indexed chunks</span>
                    <p className="mt-0.5 font-medium text-slate-200">
                      {repository.coverage.indexedChunks.toLocaleString()}
                    </p>
                  </div>
                </div>
              </div>
            )}

            {repository.commitSha && (
              <div className="mt-4 rounded-xl bg-black/20 p-4">
                <p className="text-xs text-slate-500">Indexed commit</p>
                <p className="mt-1 break-all font-mono text-xs text-slate-300">
                  {repository.commitSha}
                </p>
              </div>
            )}
          </section>
        )}

        {/* Chat section */}
        {repository && (
          <section
            className="mt-6 rounded-2xl border border-white/10 bg-white/[0.04] p-6"
            aria-labelledby="chat-heading"
          >
            <div className="mb-5 flex items-start justify-between">
              <div>
                <h2 id="chat-heading" className="text-xl font-semibold">
                  Ask About the Repository
                </h2>
                <p className="mt-1 text-sm text-slate-400">
                  Ask questions about the indexed codebase.
                </p>
              </div>

              {conversationHistory.length > 0 && (
                <button
                  type="button"
                  onClick={clearConversation}
                  aria-label="Clear conversation history"
                  className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-400 transition hover:bg-white/10 hover:text-white"
                >
                  Clear conversation
                </button>
              )}
            </div>

            {/* Sample questions when no conversation */}
            {conversationHistory.length === 0 && !asking && (
              <div className="mb-5">
                <p className="mb-2 text-xs font-medium uppercase tracking-wider text-slate-500">
                  Sample questions
                </p>
                <div className="flex flex-wrap gap-2">
                  {SAMPLE_QUESTIONS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => useSampleQuestion(q)}
                      aria-label={`Use sample question: ${q}`}
                      className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-slate-400 transition hover:border-blue-400/30 hover:bg-blue-400/5 hover:text-blue-300"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <form
              onSubmit={askQuestion}
              className="flex flex-col gap-3 sm:flex-row"
              aria-label="Ask a question"
            >
              <input
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="e.g. Where is the main entry point defined?"
                aria-label="Your question about the repository"
                className="flex-1 rounded-xl border border-white/10 bg-black/30 px-4 py-3 text-white outline-none transition focus:border-blue-400 focus:ring-1 focus:ring-blue-400/40"
              />

              <button
                type="submit"
                disabled={asking}
                aria-busy={asking}
                className="rounded-xl bg-emerald-600 px-6 py-3 font-semibold transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {asking ? (
                  <span className="inline-flex items-center gap-2">
                    <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" aria-hidden="true" />
                    Thinking…
                  </span>
                ) : (
                  "Ask"
                )}
              </button>
            </form>

            {/* Per-question error inside chat */}
            {error && asking === false && lastFailedQuestion && (
              <div
                role="alert"
                className="mt-4 flex flex-col gap-3 rounded-xl border border-red-400/20 bg-red-400/10 px-4 py-3 text-sm text-red-300"
              >
                <span>{error}</span>
                <button
                  type="button"
                  onClick={retryLastQuestion}
                  className="self-start rounded-lg border border-red-400/30 bg-red-400/10 px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-400/20 transition"
                  aria-label="Retry the last failed question"
                >
                  Retry question
                </button>
              </div>
            )}

            {/* Conversation history */}
            {conversationHistory.length > 0 && (
              <div className="mt-6 space-y-3" aria-live="polite" aria-label="Conversation history">
                <h3 className="font-semibold">Conversation</h3>
                <div className="space-y-3">
                  {conversationHistory.map((message, index) => (
                    <div
                      key={`${message.role}-${index}`}
                      className={`rounded-xl border p-4 ${
                        message.role === "user"
                          ? "border-blue-400/20 bg-blue-400/5"
                          : "border-white/10 bg-black/20"
                      }`}
                    >
                      <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
                        {message.role === "user" ? "You" : "Assistant"}
                      </p>

                      {message.role === "assistant" ? (
                        <MarkdownViewer content={message.content} />
                      ) : (
                        <p className="text-sm leading-relaxed text-slate-200">
                          {message.content}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Latest Answer detail panel */}
            {searchResult && (
              <div className="mt-6 space-y-5">
                <div className="rounded-2xl border border-white/10 bg-black/20 p-6">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="font-semibold">Latest Answer</h3>
                    <span className="text-xs text-slate-500">
                      {searchResult.resultCount} sources
                    </span>
                  </div>

                  <MarkdownViewer content={searchResult.answer} />
                </div>

                {/* Sources */}
                <div>
                  <h3 className="mb-3 font-semibold">Sources</h3>
                  <div className="space-y-2">
                    {searchResult.sources.map((source, index) => (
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
                    ))}
                  </div>
                </div>
              </div>
            )}
          </section>
        )}

        {/* Empty state */}
        {!repository && !analyzing && (
          <section className="mt-6 rounded-2xl border border-dashed border-white/10 p-12 text-center">
            <div className="text-5xl" aria-hidden="true">⌘</div>

            <h2 className="mt-4 text-xl font-semibold">
              Your repository workspace
            </h2>

            <p className="mx-auto mt-2 max-w-md text-sm text-slate-500">
              Analyze a GitHub repository above to create its searchable knowledge base.
            </p>

            <div className="mt-6 flex flex-wrap justify-center gap-2">
              {["facebook/react", "expressjs/express", "torvalds/linux"].map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() =>
                    setRepositoryUrl(`https://github.com/${example}`)
                  }
                  aria-label={`Load example: ${example}`}
                  className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5 font-mono text-xs text-slate-400 transition hover:border-blue-400/30 hover:bg-blue-400/5 hover:text-blue-300"
                >
                  {example}
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}

// ─── Stat Card ────────────────────────────────────────────────────────────────

function StatCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-white/10 bg-black/20 p-4">
      <p className="text-xs uppercase tracking-wider text-slate-500">{label}</p>
      <p className="mt-2 text-2xl font-bold text-white">
        {value.toLocaleString()}
      </p>
    </div>
  );
}
