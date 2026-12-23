# Research

| Angle | Reads | Evidence kind |
|---|---|---|
| `market` | web pages on competitors, prices, demand; your `--url` pages | `market` |
| `oss` | up to 3 comparable repositories: a clone, the README, related issues and pull requests | `oss`, `issue`, `pr` |
| `tech` | documentation of each candidate technology and StackOverflow; your `--docs-url` pages | `docs`, `so` |
| `semantic` | nothing new: sorts the rest by meaning, with the local stack (semantic-setup.md) | |

Start with the first three. Then follow the gaps that would change a decision: a costly choice without a primary source, a must-have nobody has proved feasible, a competitor you cannot describe. An optional feature without evidence is fine.

## Look, then keep

```
web  --out <run> --q "<competitor> pricing"          # prints, stores nothing
web  --out <run> --url <u,…> --q "<focus>"           # reads named pages, stores nothing
oss  --out <run> --seeds https://github.com/o/r
tech --out <run> --q "<technology> <hard requirement>"   # or --docs-url <u,…>
so   --out <run> --q "<technology> <known failure>"
research --out <run> --angles market,oss,tech --url <u,…> --docs-url <d,…>   # stores, citable
```

- `research` replaces the dossier with what this call finds: repeat all the angles and all the pinned pages. An item that disappears leaves its citation dangling; the output says which.
- `--per-source <n>` (default 6) limits what each source keeps, except pinned pages. A cut is written in the dossier notes.
- Pages are cached for a week, so a second run is cheap. `--refresh` reads them again; `--offline` makes no request at all and reports each page it misses. `cache status` and `cache clean [--all]` manage it.
- `--concurrency <n>` (default 4) limits simultaneous page reads. `--run` and `--question` are other names for `--out` and `--q`.
- Never run two commands that write in the same run folder at the same time.

## When a source does not answer

Exit 3, `not searched:` on stderr, **Incomplete** at the top of `EVIDENCE.md`: an engine refused, an API was limited, a page could not be read. When nothing answered, the previous dossier stays. This says nothing about the subject: do not write "no competitor".

- The public engines (DuckDuckGo, then Mojeek) often refuse automated clients. The market and oss angles then take repositories from GitHub's keyless search (ten requests a minute): open-source projects only, so commercial competitors are still missing. Search with your own web search tool and pin the pages. `--web-engine host` skips the public engines at once.
- An excerpt that is only a menu or a cookie banner: the page probably needs a browser. Pin another page on the subject, or propose the Firecrawl stack.
- Vague `candidateTech` or `competitors` give vague queries: make them precise.
- Still nothing: write an assumption. Never invent an `[E#]`.

A search snippet is not evidence, and a competitor's own page does not prove a technical quality. Prefer the official documentation, the issue thread, the price page. Before you choose a service that will hold users' data, also look for its recent incidents, where it stores the data and whether it signs a data-processing agreement.

## Limits and access

- GitHub issues are read with the user's `gh` login when there is one, otherwise with the public API (about 10 searches a minute). GitLab, also self-hosted, uses its public API. On other hosts only the code is read, and the notes say so.
- StackOverflow is limited to about one request a minute, so it is read one query at a time. `STACK_PAT` raises the limit.
- `--source <kind>` files what `web --url` prints under another kind. It still stores nothing.
- Local SearXNG at `CONSTRUCT_SEARXNG`, used first when it answers. `CONSTRUCT_ENGINES=<list|off>` restricts the public engines. `CONSTRUCT_PDF_ENGINE` (such as `pdftotext,native,ocr`) and `CONSTRUCT_DOC_ENGINE` (`builtin`) choose how files are read.
