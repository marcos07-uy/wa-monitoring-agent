# Report schema version 1

Reports are keyed by local calendar day in `America/Montevideo`. Markdown is under `data/reports/daily/YYYY-MM-DD.md`, and the corresponding JSONL snapshot is at `data/reports/YYYY-MM-DD.jsonl`. The demo uses `data/demo/reports/`. Readers should open the current JSONL file as a snapshot. It can change after additional processing, edits, revocations or retention.

Every row has these fields.

| Field           | Meaning                                                             |
| --------------- | ------------------------------------------------------------------- |
| `schemaVersion` | Integer `1`                                                         |
| `type`          | `coverage`, `observation` or `alert`                                |
| `day`           | Local date as YYYY-MM-DD                                            |
| `timezone`      | `America/Montevideo`                                                |
| `period`        | Inclusive `start` and exclusive `end` in ISO 8601 with local offset |
| `generatedAt`   | Snapshot generation time                                            |
| `observedUntil` | The earlier of period end and generation time                       |

The first row has type `coverage`. `gaps` holds possible collection gaps with `start`, `end` and `reason`. A null `end` means the gap continues to the observed boundary or its end is unknown. A point marker can have identical start and end. Reasons include `capture_not_started`, `restart`, `disconnect`, `checkpoint_stale`, `non_live_batch_excluded`, and `bulk_delete_unresolved`. `lastIngest` and `lastAnalysis` are the latest known global checkpoints or null. `pending` counts unprocessed revisions in the period, including active claims. `retrying` is the subset with at least one prior failure.

`activity` is an array with a `chat` pseudonym, `chatType` (`direct` or `group`), a `participantIds` array of pseudonyms, and the integer counts `sent`, `received`, `unsupported`, `deleted`, `pending`, `retrying`, and `participants`. Unsupported and deleted totals are included in the direction counts. An empty array alongside an open gap means there is no activity to assess from that interval.

Finding rows have `id` for deduplication within a snapshot series, a `chat` pseudonym, `messageTime` for the latest supporting target, and `analyzedAt`. `source` is `local` or `openai`. `severity` is `none`, `low`, `medium` or `high`. Severity `none` creates an observation and other levels create alerts. `category` is `normal`, `bullying`, `threat`, `self_harm`, `coercion` or `other`. `confidence` is `low`, `medium` or `high` and reflects a heuristic or model judgment. `summary` and `followUp` are short strings. `messageIds` are pseudonymous references for targets and supporting context. `evidence` holds up to two objects with `messageId` and excerpt text, each capped at 120 characters.

Free-text summaries and follow-up suggestions are in Spanish. Evidence excerpts keep the language of the original message. Field names and enum values are stable.

Synthetic example with one chat and a possible gap.

```jsonl
{"schemaVersion":1,"type":"coverage","day":"2026-12-11","timezone":"America/Montevideo","period":{"start":"2026-12-11T00:00:00-03:00","end":"2026-12-12T00:00:00-03:00"},"generatedAt":"2026-12-11T19:30:00-03:00","observedUntil":"2026-12-11T19:30:00-03:00","gaps":[{"start":"2026-12-11T18:40:00-03:00","end":"2026-12-11T18:45:00-03:00","reason":"disconnect"}],"pending":0,"retrying":0,"lastIngest":"2026-12-11T19:00:00-03:00","lastAnalysis":"2026-12-11T19:01:00-03:00","activity":[{"chat":"11111111111111111111111111111111","chatType":"direct","participantIds":["55555555555555555555555555555555","66666666666666666666666666666666"],"sent":1,"received":2,"unsupported":0,"deleted":0,"pending":0,"retrying":0,"participants":2}]}
{"schemaVersion":1,"type":"alert","day":"2026-12-11","timezone":"America/Montevideo","period":{"start":"2026-12-11T00:00:00-03:00","end":"2026-12-12T00:00:00-03:00"},"generatedAt":"2026-12-11T19:30:00-03:00","observedUntil":"2026-12-11T19:30:00-03:00","id":"22222222222222222222222222222222","chat":"11111111111111111111111111111111","messageTime":"2026-12-11T19:00:00-03:00","analyzedAt":"2026-12-11T19:01:00-03:00","severity":"medium","category":"bullying","confidence":"medium","source":"local","summary":"Se repitieron comentarios que podrían excluir a alguien. El tono y a quién iban dirigidos son inciertos.","followUp":"Preguntale en privado cómo se sintió durante la conversación.","messageIds":["33333333333333333333333333333333","44444444444444444444444444444444"],"evidence":[{"messageId":"33333333333333333333333333333333","excerpt":"Nadie te quiere."}]}
```
