# The brief: `brief.json`

The interview fills this file; `research` and `render` read it. Ask one question at a time and recommend an answer. State what you infer ("I assume one developer and no budget") instead of asking it. If the user cannot decide, propose a default and record the hesitation as an open question. A thin brief is allowed: it only leaves more to decide later. `render` refuses a brief without an idea, or with neither a problem nor a goal.

| Field | What goes in it |
|---|---|
| `product.name`, `.problem`, `.users[]`, `.valueProp` | who hurts today and why, one sentence; 1 to 3 user types; why this rather than what exists |
| `goals[]` | outcomes with a number if possible ("re-find any article in seconds"), not features |
| `nonGoals[]` | what is deliberately not built |
| `featureWishlist[]` | `{title, priority: "must"\|"should"\|"could", notes, module?}`. The priority orders the build plan. `notes` with a verb and a limit gives better criteria. Titles must be unique: the build progress is keyed by title and `check` fails on a duplicate |
| `modules[]` | optional: `{id, name, description?, dependsOn?}`, for a product with separate parts (see srd-authoring.md). Then every feature needs a `module` |
| `constraints` | only `budget`, `timeline`, `team`, `compliance[]`; any other key is dropped with a warning |
| `candidateTech[]` | technologies to evaluate. Research covers the first 3 (`--max-tech` changes it) |
| `competitors[]`, `ossSeeds[]` | named alternatives; comparable open-source repositories (URL or `owner/repo`), at most 3 are read |
| `nfrPriorities[]` | performance, security, privacy, accessibility and so on |
| `design` | optional: `platforms[]`, `brandConstraints`, `referenceSystems[]`, `accessibilityTarget`, `tone` |
| `openQuestions[]` | real decisions the user has not made. Each one blocks `check` until it is settled |

`[]` marks an array of strings. A bare string there becomes a one-element array, with a warning.

A user often gives a symptom or a feature first. "People lose track of articles" hides two problems, losing them while saving and losing them when searching; propose the sharper one. "Full-text search" is a feature; the goal is what it must achieve. "Everything is a must" gives a plan without an order: ask what the first release cannot do without.

## Example

```json
{
  "schemaVersion": 1,
  "idea": "a self-hosted read-it-later app with fast full-text search and tagging",
  "product": {
    "name": "Readpile",
    "problem": "People save articles to read later but never find them again; hosted services lock data in and die.",
    "users": ["self-hosting individuals", "small teams sharing a knowledge base"],
    "valueProp": "Own your reading queue: a private, fast, searchable archive of everything you save."
  },
  "goals": ["A user can save and reliably re-find any article within seconds"],
  "nonGoals": ["A hosted multi-tenant SaaS offering"],
  "constraints": {
    "budget": "side project, near-zero infrastructure budget",
    "timeline": "MVP in 8 weeks",
    "team": "one full-stack developer",
    "compliance": ["GDPR (self-hosted, user owns data)"]
  },
  "candidateTech": ["PostgreSQL", "Meilisearch", "Next.js"],
  "competitors": ["Pocket", "Instapaper"],
  "ossSeeds": ["https://github.com/wallabag/wallabag"],
  "featureWishlist": [
    {
      "title": "Save an article from a URL or browser extension",
      "priority": "must",
      "notes": "Store the readable content offline, so that the saved copy renders when the original site is gone."
    }
  ],
  "nfrPriorities": ["performance", "privacy", "reliability"],
  "openQuestions": []
}
```
