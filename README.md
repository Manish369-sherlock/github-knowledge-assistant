# GitHub Knowledge Assistant

A local-first assistant for asking questions about public GitHub repositories. It indexes selected source and documentation files, creates local embeddings, retrieves repository evidence, and returns an answer grounded in the retrieved code.

The project has an Express API in `server/` and a Next.js interface in `web/`.

## What it does

- Accepts a public GitHub repository URL and indexes a curated set of source, configuration, and documentation files.
- Prioritizes architectural files and uses a bounded file and chunk budget for larger repositories.
- Creates 384-dimensional embeddings locally with `Xenova/all-MiniLM-L6-v2`.
- Stores vectors and repository metadata in local JSON files under `server/data/`.
- Uses cosine similarity plus code-aware reranking for exact symbols, definitions, parameters, call sites, branches, and implementation-flow questions.
- Expands a selected implementation chunk with adjacent chunks so multi-chunk functions retain their surrounding logic.
- Keeps short conversation history for follow-up retrieval queries.
- Produces a deterministic repository-grounded fallback answer by default; no Hugging Face token or credits are required for normal use.

## Architecture

```text
Next.js web app
        |
        v
Express API
  |             |
  v             v
GitHub API   Local embedding model
  |             |
  +------> local vector store
                  |
                  v
       semantic retrieval + code-aware reranking
                  |
                  v
       repository-grounded answer and sources
```

For a concrete symbol flow question such as `How does updateReducerImpl process baseQueue?`, retrieval anchors the result on the function definition and includes neighboring chunks containing its continuation. This avoids substituting later call sites for the actual implementation.

## Requirements

- Node.js 20 or newer
- A GitHub personal access token that can read the public repositories you want to analyze

## Setup

Install dependencies separately for the API and web app:

```powershell
cd server
npm install

cd ..\web
npm install
```

Create `server/.env` with your GitHub token:

```env
GITHUB_TOKEN=your_github_token
```

`server/.env` is ignored by Git. Do not commit it.

## Run locally

Start the API:

```powershell
cd server
npm run dev
```

In another terminal, start the web app:

```powershell
cd web
npm run dev
```

Open `http://localhost:3000`, analyze a public GitHub repository URL, then ask questions about the indexed codebase. The API listens on `http://localhost:4000` by default.

## API

### Analyze a repository

`POST /api/repositories/analyze`

```json
{
  "repositoryUrl": "https://github.com/facebook/react"
}
```

The response includes the repository identifier, selected-file and chunk counts, vector count, indexed commit SHA, and whether a valid cached index was reused.

### Search an indexed repository

`POST /api/repositories/search`

```json
{
  "repositoryId": "facebook/react",
  "query": "How does updateReducerImpl process baseQueue?",
  "limit": 5,
  "conversationHistory": []
}
```

The response includes the repository-grounded answer and the exact chunks used as sources. `conversationHistory` is optional.

## Answer generation mode

The deterministic fallback is always available and is the default. It only uses retrieved repository chunks and does not call an external answer model.

An optional Hugging Face chat-completions path can be enabled explicitly:

```env
ENABLE_HF_GENERATION=true
HF_TOKEN=your_hugging_face_token
HF_MODEL=Qwen/Qwen2.5-Coder-32B-Instruct
```

If it is disabled, not configured, or an external request fails, the assistant returns the local repository-grounded fallback instead. Keep tokens in `server/.env`; never commit them.

## Local data and cache

The server creates these ignored files when a repository is indexed:

- `server/data/vectors.json` — persisted embedding vectors and chunk content
- `server/data/repositories.json` — repository cache metadata

The cache is reused only when the indexed commit SHA and index version match. Changing retrieval/indexing behavior can require a re-index so updated logic is applied to fresh data.

## Validation

Build the server:

```powershell
cd server
npm run build
```

Build the web app:

```powershell
cd web
npm run build
```

With the API running and `facebook/react` already indexed, run the supplied search evaluation:

```powershell
cd tests
.\search-evaluation.ps1
```

## Current scope

- Public GitHub repositories only
- Local JSON persistence rather than a hosted vector database
- A bounded selection of repository files and chunks, rather than a full-repository index
- The default answer mode is extractive and repository-grounded; optional external generation is opt-in
