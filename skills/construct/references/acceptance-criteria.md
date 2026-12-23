# Acceptance criteria and targets

One test for each criterion: a developer can write an automated test from it without asking a question. That takes something a test can observe, a number with a unit instead of an adjective, and who does what through which surface.

> Bad: **Then** the result of "save an article" is persisted and visible to the user.
>
> Good: **Given** a logged-in user and a reachable article URL, **when** they submit it in the web app, **then** the title and text are stored locally and the article is at the top of their list within 2 seconds [E4].

> Bad: **Given** something goes wrong, **then** an error is shown.
>
> Good: **Given** the URL answers 404 or nothing within 10 seconds, **when** the user submits it, **then** the save is refused with that reason, nothing partial is stored, and the URL stays in the field for another try.

> Good, with a limit found in an issue thread: **Given** a Pocket export of up to 10,000 articles, **when** the user imports it, **then** items are saved in batches with visible progress, and an item that fails is skipped and listed; the import does not stop [E5].

## Targets of the non-functional requirements

| Category | What the target fixes | Example |
|---|---|---|
| performance | latency at a percentile, under a load, on known hardware | search p95 under 300 ms with 50 users |
| reliability | availability over a period; data loss and time to restore | backups lose at most 24 h, restored within 1 h |
| security | who may do what, secrets, dependencies | every endpoint needs a session; no secret in logs |
| usability | a task, a time, without help | a new user saves a first article in under 2 minutes |
| observability | what can be diagnosed without repeating the failure | each request has an id found in the logs |
| cost | cost against the budget of the brief | under 10 € a month for 1,000 users |
| accessibility | the level and the screens it covers | WCAG 2.2 AA on save, read and search |
| privacy | the user's rights and the retention | export and delete available; logs kept 90 days |

A figure comes from the brief or from evidence. If you choose it yourself, say so in the target ("target, not validated"). `check` warns about each default figure left by the renderer.
