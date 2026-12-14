# Architecture

```mermaid
flowchart LR
    F[Synthetic Baileys event fixtures] --> A[Baileys event adapter]
    A --> S[(Private SQLite)]
    S --> W[Analysis worker]
    W --> R[Local rules]
    W --> O[Optional OpenAI analyzer]
    R --> W
    O --> W
    W --> S
    S --> P[Report generator]
    P --> M[Daily Markdown and JSONL]
```

The event adapter consumes the published Baileys v7 event types. A live socket is gated off because the stock implementation sends presence and delivery receipts automatically. The adapter has no network calls. Its methods translate direct and group live upserts, message edits, individual deletion events, identity alias updates, and connection state. Non-live batches produce a coverage marker and history bodies never enter SQLite. Media and special wrappers are represented by content types.

The storage boundary keys message records by keyed hashes of canonical chat, transport message ID, and group participant. The child is represented by a stable local participant identity. Alternate phone-number and LID addresses share an identity if Baileys provides a mapping before the two addresses have already been used separately. A late mapping can leave split identities. The app stores keyed hashes only and avoids collecting contact display names. The keyed hash secret and hashed aliases stay in SQLite for stable identifiers across restarts.

Incoming batches commit atomically. A relevant mutation advances the revision and clears the processing checkpoint. An individual deletion can create a tombstone even when the original was missed. Original payloads are discarded after extracting supported text and attachment type. Edits use the timestamp supplied by Baileys where available. Same-timestamp conflicts are resolved by arrival order. Ambiguous bulk deletion events are recorded as a gap.

Each worker claims one chat batch transactionally, with a three-minute lease and a bounded one-hour context window. Targets are new or changed revisions. Nearby older messages may be read as context. A completed batch writes findings and analysis checkpoints in one transaction. On failure it preserves any local rule findings and sets exponential retry delays. On restart expired leases become eligible again, and stale workers cannot commit over another claim. A crash after an external request can cause a repeat request. Local findings are deduplicated on retry. Context may be seen more than once, and findings with changed references are invalidated.

The report generator reads a consistent SQLite snapshot inside a write transaction and replaces each report file atomically. The JSONL and Markdown pair can temporarily reflect different generations if publishing is interrupted. Re-running reporting regenerates both files. JSONL starts with coverage metadata so readers can identify the generation.

Node 26.15.0 supplies `node:sqlite`; migrations are versioned with SQLite `user_version`. Baileys v7 is ESM and uses LID and alternate JID fields, explicit history event types, and protocol-specific edit/revoke envelopes. The app pins the published unscoped `baileys` package. [Baileys v7 migration](https://baileys.wiki/migration/v7) · [Baileys events](https://baileys.wiki/concepts/events)
