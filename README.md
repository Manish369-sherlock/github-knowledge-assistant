# GitHub Knowledge Assistant

**Ask a question about a public repository and follow the answer back to the code.** The assistant indexes source files and documentation locally, ranks matching passages by meaning and builds an answer from the retrieved text.

**Next.js · TypeScript · Express · Transformers.js · Docker Compose**

## Try a source-backed search

1. Start the stack below and open the web app.
2. Analyze `https://github.com/Manish369-sherlock/github-knowledge-assistant`.
3. Ask **“Where does the server check that the GitHub token is configured?”**
4. Compare the cited lines with [the environment configuration](server/src/config/env.ts) and [the GitHub client](server/src/services/github.service.ts). If the answer misses a caller, search for `requireGithubToken` directly.

## Quick start

From the repository root, with Docker and the Compose plugin installed, copy the example settings on a fresh checkout.

```sh
cp .env.example .env
```

Set `GITHUB_TOKEN` in your local `.env` for GitHub requests. Keep the token on the server. The first model download and repository import need network access.

```sh
docker compose up --build
```

Open `http://localhost:3000`. The API listens on `http://localhost:4000`. Check `GET /api/health` for liveness and `GET /api/ready` for storage readiness. Stop the containers with `docker compose down`. The named `server-data` volume retains the index at `/app/data`.

## Architecture

| Stage | Implementation |
| --- | --- |
| Read | [Ingestion](server/src/services/ingestion.service.ts) collects repository content. [Chunking](server/src/services/chunking.service.ts) splits it into searchable passages. |
| Embed | [Transformers.js](server/src/services/embedding.service.ts) runs `Xenova/all-MiniLM-L6-v2` locally to produce 384-dimensional vectors. |
| Store | The [partitioned store](server/src/services/storage/partitioned-store.service.ts) persists metadata and binary `Float32` vectors under `server/data/partitions` in a local checkout. |
| Retrieve | [Vector scoring](server/src/services/vector.service.ts) uses cosine similarity. The [search service](server/src/services/search.service.ts) ranks evidence for the query. |
| Answer | The [answer builder](server/src/services/answer.service.ts) assembles text from matches using rules. No hosted generative model is required. |

An index represents the files fetched during analysis. Verify important claims against the current source, especially after the upstream repository changes.

## API walkthrough

Run these requests in a POSIX shell after starting the API. Use the repository ID returned by analysis when searching a different project.

```sh
curl -X POST http://localhost:4000/api/repositories/analyze \
  -H 'Content-Type: application/json' \
  -d '{"repositoryUrl":"https://github.com/Manish369-sherlock/github-knowledge-assistant"}'

curl -X POST http://localhost:4000/api/repositories/search \
  -H 'Content-Type: application/json' \
  -d '{"repositoryId":"Manish369-sherlock/github-knowledge-assistant","query":"Where is the GitHub token checked?"}'
```

`GET /api/repositories` lists indexed repositories. `DELETE /api/repositories/:owner/:repo` removes the selected local index. Reanalyze to rebuild it.

<details>
<summary><strong>Local development, configuration and tests</strong></summary>

Use Node.js 22 and npm. Run the following once from a fresh checkout and configure the two local environment files before starting development.

```sh
npm ci --prefix server
npm ci --prefix web
cp server/.env.example server/.env
cp web/.env.example web/.env.local
```

| Setting | Purpose |
| --- | --- |
| `NODE_ENV` | Runtime mode for the server. |
| `PORT` or `SERVER_PORT` | API port, default `4000`. |
| `CORS_ORIGIN` | Allowed browser origins. Match the web app’s origin. |
| `GITHUB_TOKEN` | Server-side GitHub access for uncached content. |
| `NEXT_PUBLIC_API_URL` | Browser-visible API base, typically `http://localhost:4000/api`. |

Run `npm run dev:server` and `npm run dev:web` in separate terminals. For a production build, run `npm run build`, then `npm start` for the API and `npm start --prefix web` for the UI.

Run `npm test` from the root to invoke [tests/run-all.mjs](tests/run-all.mjs). The [CI workflow](.github/workflows/ci.yml) and [individual suites](tests/suites) describe the checks.

</details>

## Troubleshooting

- **HTTP 429** — Pause repeated requests and check whether the limit comes from the application or GitHub before retrying.
- **Missing `GITHUB_TOKEN`** — The server can start without a token. Configure it and restart the API before fetching an uncached repository.
- **Index unavailable** — Check readiness, free space and write access to the data directory. Confirm the expected volume is mounted before rebuilding an index.

## License

MIT, as declared in this project’s original README.

