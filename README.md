# GitHub Knowledge Assistant

A local-first, zero-external-database semantic search and grounding assistant for public GitHub repositories. It indexes source and documentation files, generates 384-dimensional dense embeddings locally via `@huggingface/transformers` (`Xenova/all-MiniLM-L6-v2`), persists vector partitions in binary Float32 format, and performs code-aware semantic retrieval with deterministic grounded answer synthesis.

The project is structured as a full-stack monorepo:
- **`server/`**: Express API with TypeScript, local ONNX embeddings, rate limiting, and partitioned file storage.
- **`web/`**: Next.js 16 (App Router) interface with React 19, Markdown rendering, copyable code blocks, and chat UX.

---

## Architecture

```text
               ┌──────────────────────────────────────────────┐
               │          Next.js Web Frontend (web/)         │
               │  - React 19 / Markdown / Standalone Bundle   │
               └──────────────────────┬───────────────────────┘
                                      │ HTTP (NEXT_PUBLIC_API_URL)
                                      ▼
               ┌──────────────────────────────────────────────┐
               │          Express Backend API (server/)       │
               │  - Security Headers (Helmet-equivalent)      │
               │  - Sliding-Window Rate Limiting (In-Memory)  │
               │  - CORS Allowlist & Input Validation         │
               └──────────────┬───────────────────────────────┘
                              │
            ┌─────────────────┴──────────────────┐
            ▼                                    ▼
┌───────────────────────┐            ┌───────────────────────────┐
│      GitHub API       │            │  Local Embedding Pipeline │
│  - Tarball Streaming  │            │  - Xenova/all-MiniLM-L6-v2│
│  - REST Tree Fallback │            │  - 384-dim Float32 arrays │
└───────────────────────┘            └─────────────┬─────────────┘
                                                   ▼
                                     ┌───────────────────────────┐
                                     │  Partitioned Vector Store │
                                     │  - server/data/partitions │
                                     │  - Binary .bin vectors    │
                                     │  - Metadata .json index   │
                                     └─────────────┬─────────────┘
                                                   ▼
                                     ┌───────────────────────────┐
                                     │ Semantic Retrieval Engine │
                                     │  - Cosine similarity      │
                                     │  - AST symbol reranking   │
                                     │  - Grounded deterministic │
                                     │    answer synthesis       │
                                     └───────────────────────────┘
```

---

## Quickstart with Docker Compose

The fastest way to deploy the entire stack is with Docker Compose. This runs both the backend API and frontend web application inside optimized, non-root Linux containers with persistent vector volume storage.

### 1. Prerequisites
- Docker Engine 20.10+ and Docker Compose v2.0+

### 2. Configure Environment
Copy the example environment template:
```bash
cp .env.example .env
```
Edit `.env` to include your personal GitHub token (optional for offline evaluation, recommended for indexing public repos):
```env
GITHUB_TOKEN=your_github_personal_access_token
CORS_ORIGIN=http://localhost:3000
NEXT_PUBLIC_API_URL=http://localhost:4000/api
```

### 3. Build & Run
```bash
docker compose up --build
```

- **Frontend Web UI:** `http://localhost:3000`
- **Backend API:** `http://localhost:4000`
- **Health Check:** `http://localhost:4000/api/health`
- **Readiness Probe:** `http://localhost:4000/api/ready`

Indexed vector partitions are persisted inside the named volume `server-data` mapped to `/app/data`, surviving container restarts.

To stop the containers:
```bash
docker compose down
```

---

## Bare-Metal Development & Production Run

### Prerequisites
- **Node.js**: `20.x` or `22.x` LTS
- **npm**: `9.x` or higher

### 1. Installation
Install all dependencies across the monorepo from the root directory:
```bash
npm run build:server
npm run build:web
```
*(Or install inside `server/` and `web/` directories via `npm install`)*

### 2. Environment Configuration
Create the server environment file `server/.env`:
```bash
cp server/.env.example server/.env
```
Populate `server/.env`:
```env
NODE_ENV=development
PORT=4000
CORS_ORIGIN=http://localhost:3000
GITHUB_TOKEN=your_github_token_here
```

Create the frontend environment file `web/.env.local`:
```bash
cp web/.env.example web/.env.local
```
Populate `web/.env.local`:
```env
NEXT_PUBLIC_API_URL=http://localhost:4000/api
```

### 3. Running in Development Mode
Start both services in separate terminals:

**Terminal 1 (Backend API with hot reload):**
```bash
npm run dev:server
# Runs tsx watch src/server.ts on http://localhost:4000
```

**Terminal 2 (Frontend Web Client):**
```bash
npm run dev:web
# Runs next dev on http://localhost:3000
```

### 4. Running in Production Mode
Compile TypeScript backend and create standalone Next.js production build:
```bash
npm run build
```

Start the production server:
```bash
npm start
# Runs node dist/server.js
```

---

## Environment Variable Reference

### Server Configuration (`server/.env`)

| Variable | Type | Default | Description |
|---|---|---|---|
| `NODE_ENV` | string | `development` | Application runtime environment (`development`, `production`, `test`). In production, error stack traces and internal filesystem paths are sanitized. |
| `PORT` / `SERVER_PORT` | number | `4000` | Port number the Express API binds to. |
| `CORS_ORIGIN` | string | `""` | Comma-separated allowlist of permitted origins (e.g. `http://localhost:3000,https://app.example.com`). In development, localhost origins are allowed by default. |
| `GITHUB_TOKEN` | string | `undefined` | GitHub Personal Access Token (`read:packages` or public repo read). Optional on startup; required only when ingesting or fetching un-cached repositories. |

### Frontend Configuration (`web/.env.local`)

| Variable | Type | Default | Description |
|---|---|---|---|
| `NEXT_PUBLIC_API_URL` | string | `http://localhost:4000/api` | Base URL of the backend API reachable by the browser. |

---

## API Endpoints Reference

### Diagnostics & Probes

#### `GET /api/health`
Lightweight diagnostic healthcheck reporting operational status without invoking embedding models or filesystem writes. Safe for external uptime monitoring.
- **Response (200 OK):**
  ```json
  {
    "success": true,
    "service": "github-knowledge-assistant-api",
    "status": "healthy",
    "uptime": 142.3,
    "environment": "production",
    "timestamp": "2026-09-08T12:00:00.000Z",
    "memory": {
      "heapUsedMb": 74.2,
      "heapTotalMb": 112.5,
      "rssMb": 160.1
    },
    "repositories": {
      "count": 2,
      "totalChunks": 340,
      "totalVectors": 340
    }
  }
  ```

#### `GET /api/ready`
Kubernetes / container readiness probe verifying storage directory read/write access.
- **Response (200 OK):** Storage accessible, system ready to process requests.
- **Response (503 Service Unavailable):** Storage directory inaccessible or filesystem failure.

---

### Repository Operations

#### `POST /api/repositories/analyze`
Downloads, filters, chunks, and indexes a public GitHub repository. Rate-limited to 20 requests/minute.
- **Request Body:**
  ```json
  {
    "repositoryUrl": "https://github.com/facebook/react"
  }
  ```
- **Response (200 OK):**
  ```json
  {
    "success": true,
    "data": {
      "repositoryId": "facebook/react",
      "filesIndexed": 42,
      "chunksIndexed": 128,
      "vectorsIndexed": 128,
      "commitSha": "a1b2c3d4e5f6...",
      "fromCache": false
    }
  }
  ```

#### `POST /api/repositories/search`
Executes semantic vector search and symbol reranking, returning grounded answers with code citations. Rate-limited to 120 requests/minute.
- **Request Body:**
  ```json
  {
    "repositoryId": "facebook/react",
    "query": "How does updateReducerImpl process baseQueue?",
    "limit": 5,
    "conversationHistory": []
  }
  ```
- **Response (200 OK):**
  ```json
  {
    "success": true,
    "data": {
      "answer": "In `packages/react-reconciler/src/ReactFiberHooks.js`, updateReducerImpl handles baseQueue by...",
      "sources": [
        {
          "filePath": "packages/react-reconciler/src/ReactFiberHooks.js",
          "chunkIndex": 16,
          "score": 0.892,
          "content": "function updateReducerImpl(hook, current, reducer) { ..."
        }
      ]
    }
  }
  ```

#### `DELETE /api/repositories/:owner/:repo`
Clears local storage partition and metadata cache for the specified repository.
- **Response (200 OK):**
  ```json
  {
    "success": true,
    "message": "Repository facebook/react removed from index"
  }
  ```

---

## Local Partitioned Storage

Vector embeddings and repository metadata are stored under `server/data/`:
```
server/data/
├── repositories.json                 <-- Global registry of indexed repositories & commit SHAs
└── partitions/
    └── facebook__react/
        ├── metadata.json             <-- Chunk text, token bounds, line ranges, symbol tags
        └── vectors.bin               <-- Contiguous Float32Array binary vector store
```

### Storage Characteristics
- **Zero Database Requirement:** Runs anywhere without Postgres, pgvector, Redis, or SQLite.
- **High Concurrency & Atomic Writes:** Vector partitions use in-memory per-partition mutex locks with atomic temporary-file swap (`.tmp` -> rename).
- **Float32 Binary Packing:** Embeddings are written as raw 32-bit floating point buffers (384 dimensions × 4 bytes = 1,536 bytes per chunk), saving ~60% disk space compared to JSON arrays.

---

## Automated Testing & CI/CD

The repository includes 10 automated test suites covering all architectural layers.

### Run All Tests
Execute the unified master test orchestrator:
```bash
npm test
# Equivalent to: node tests/run-all.mjs
```

### Run Individual Test Suites
```bash
node tests/suites/phase4-step1-security.mjs   # Security headers, CORS, rate limiting
node tests/suites/phase4-step2-env.mjs        # Env defaults, token degradation
node tests/suites/phase4-step3-frontend.mjs   # Markdown rendering, copy button, UX, A11y
node tests/suites/phase4-step4-api.mjs        # Health & readiness probes, error handling
node tests/suites/phase4-step6-docker.mjs     # Dockerfiles, Compose, non-root security
node tests/suites/phase4-step7-docs.mjs       # Documentation & route synchronization
node tests/suites/phase3-storage.mjs          # Partitioned store, binary vectors, concurrency
node tests/suites/phase2-ingestion.mjs        # Tokenizer, line chunking, tarball extraction
node tests/suites/subject-switching.mjs       # Multi-turn conversational context switching
node tests/suites/cross-language.mjs          # Multi-language AST parsing & symbol extraction
node tests/suites/regression.mjs              # React grounded Q&A regression suite
```

### CI/CD Pipeline
GitHub Actions automatically runs on every push and pull request via [`.github/workflows/ci.yml`](.github/workflows/ci.yml) against **Node.js 20.x** and **22.x LTS** on `ubuntu-latest`.

---

## Operational Runbook & Troubleshooting

### 1. Rate Limiting (HTTP 429)
The API applies sliding-window in-memory rate limiting:
- `/api/repositories/analyze`: 20 requests per minute
- `/api/repositories/search`: 120 requests per minute

**Symptoms:** HTTP 429 status code with message `"Too many requests from this IP. Please try again later."`
**Resolution:**
- Inspect response headers: `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`.
- Wait until the reset window has elapsed before retrying.

### 2. Missing `GITHUB_TOKEN` Behavior
**Behavior:**
- The server starts successfully and passes health/readiness checks without a `GITHUB_TOKEN`.
- Querying previously indexed repositories works completely offline without a token.
- Attempting to index a new repository without a token fails with: `"GitHub operations require a valid GITHUB_TOKEN configured in your environment or server/.env file."`
**Resolution:**
- Add a valid Personal Access Token to `server/.env` or docker-compose environment.

### 3. Cache Recovery & Manual Reindexing
If a repository index is corrupted or you wish to force re-indexing:
1. Issue a `DELETE` request:
   ```bash
   curl -X DELETE http://localhost:4000/api/repositories/facebook/react
   ```
2. Re-analyze the repository via `POST /api/repositories/analyze`.
3. Alternatively, delete the specific folder under `server/data/partitions/<owner>__<repo>`.

### 4. Memory & Resource Sizing
- **RAM Requirement:** Minimum 1GB RAM recommended (~300MB baseline + ~500MB during ONNX model inference).
- **CPU:** Embedding generation utilizes multi-core SIMD instructions.
- **Disk:** Vector storage consumes ~1.5KB per chunk. An index of 200 chunks requires <350KB of storage.

---

## License

MIT License. Developed for local-first GitHub repository semantic intelligence.
