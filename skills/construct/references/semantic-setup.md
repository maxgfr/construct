# Optional local stacks

Research works without them. Both need Docker, no key, and keep the data on the machine. Starting or stopping one is the user's decision (SKILL.md, safety rule 2).

| Command | Starts | Cost | What it gives |
|---|---|---|---|
| `semantic up` | Qdrant :6333, Ollama :11434, SearXNG :8888 | the Ollama image alone is over 1.6 GB, plus the model `nomic-embed-text` | `--semantic` ranks evidence by meaning; web search through SearXNG |
| `firecrawl up` | Firecrawl :3002, four helpers, SearXNG | about 3 GB of images and 4 GB of memory | pages read with a real browser: the only way to read a page built by JavaScript |

`semantic status`, `firecrawl status` only look. `down` stops a stack. `up` waits until the containers are healthy; a slow download has 20 minutes (`CONSTRUCT_DOCKER_PULL_TIMEOUT_MS`).

- Use the first with `research --angles market,oss,tech,semantic --semantic`. If it does not answer, the ordinary order is kept and a note says so.
- Firecrawl is used for every page as soon as it answers. It is about three times slower than the built-in reader. If it fails on a page, the built-in reader takes over and the notes name the page. `--firecrawl off` ignores it, `--firecrawl <url>` points elsewhere, `--web-engine firecrawl` also searches with it.

| Variable | Default |
|---|---|
| `CONSTRUCT_OLLAMA` | `http://localhost:11434` |
| `CONSTRUCT_EMBED_MODEL` | `nomic-embed-text` |
| `CONSTRUCT_SEARXNG` | `http://localhost:8888` |
| `CONSTRUCT_FIRECRAWL` | `http://localhost:3002`, or `off` |
| `CONSTRUCT_FIRECRAWL_KEY` | none; only for a hosted Firecrawl, which then receives the page addresses |
