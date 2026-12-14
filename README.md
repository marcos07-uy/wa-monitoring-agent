# WhatsApp conversation review

A local review tool for a parent supervising a child’s WhatsApp conversations. It queues captured direct and group messages in SQLite, reviews new or changed messages, and writes daily Markdown and JSONL reports in America/Montevideo time. Local rules work without an API key. Reports are for a parent to review and discuss privately.

**Live WhatsApp capture is blocked in this release.** Baileys 7.2.1 automatically sends a presence update on connect and delivery receipts during receive. Even `markOnlineOnConnect: false` sends an unavailable presence update. The published client offers no configuration that disables both. The `link` preflight exits before creating a socket or displaying a QR code. A supported passive transport is needed to enable pairing and live capture under the read-only requirement. The Baileys event adapter and the entire downstream pipeline can be exercised locally with synthetic events. [Baileys 7.2.1 release](https://github.com/WhiskeySockets/Baileys/releases/tag/v7.2.1) · [Socket configuration](https://baileys.wiki/concepts/socket-config)

## Setup and dry run

Prerequisites are Node.js **26.15.0** (Active LTS), its bundled npm, and a local filesystem with private file permissions. Node supplies SQLite. npm installs from the committed lockfile with lifecycle scripts disabled. [Node.js 26.15.0 release](https://nodejs.org/en/blog/release/v26.15.0)

```sh
nvm install
nvm use
npm ci
npm run build
npm start -- demo
```

Open the dated files under `data/demo/reports/daily/` and `data/demo/reports/`. The demo uses synthetic events, its own database, and local rules regardless of `.env`. Running it again deduplicates the fixture message IDs within retention.

| Command                          | Behavior                                                      |
| -------------------------------- | ------------------------------------------------------------- |
| `npm start -- demo`              | Run an isolated synthetic exercise with zero API calls        |
| `npm start -- link`              | Check live pairing support. Currently exits before connecting |
| `npm start -- run`               | Poll the local queue and refresh daily reports once a minute  |
| `npm start -- analyze`           | Process work currently ready and refresh reports              |
| `npm start -- report 2026-12-11` | Render one retained local date. Omit the date for today       |
| `npm start -- prune`             | Apply retention and refresh the remaining reports             |

The regular commands use `data/monitor.sqlite` and `data/reports/`. With live linking blocked, they can display collection state but will have no real messages to review. See [operations](docs/operations.md) for recovery, unlinking, backup and deletion.

## Configuration

Optionally copy `.env.example` to `.env` and fill in only the settings you need. Restrict it to the operator account with `chmod 600 .env` on POSIX. Environment variables override the file.

| Variable                                                  | Default and behavior                                                                                                         |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `ANALYZER`                                                | `local`. Set to `openai` for rules plus contextual model analysis in `run` and `analyze`                                     |
| `OPENAI_API_KEY`                                          | Unset. Use a key scoped to the approved OpenAI project. Format is validated locally and the API validates authorization      |
| `OPENAI_MODEL`                                            | Unset. Choose a model that supports Responses Structured Outputs and in-memory prompt caching under project ZDR              |
| `OPENAI_ZDR_CONFIRMED`                                    | `false`. Set `true` only after confirming Zero Data Retention is active for the project and compatible with the chosen model |
| `RETENTION_DAYS`                                          | `7`. Range 1–90. Applies to message content, related findings, and report files                                              |
| `BATCH_SIZE`                                              | `12`. Range 1–50 new or changed messages per chat batch                                                                      |
| `CONTEXT_SIZE`                                            | `8`. Range 0–25 nearby rows within an hour of the batch anchor                                                               |
| `MAX_INPUT_CHARS`                                         | `12000`. Range 2000–50000 for message text before JSON and instructions                                                      |
| `MAX_OUTPUT_TOKENS`                                       | `1800`. Range 256–8000                                                                                                       |
| `OPENAI_INPUT_USD_PER_MTOK`, `OPENAI_OUTPUT_USD_PER_MTOK` | Optional model rates per million tokens. Set both for a per-request estimate                                                 |

### Optional OpenAI analysis

Enabling OpenAI sends bounded excerpts of conversation text and pseudonymous identifiers to OpenAI. Phone numbers, URLs, email addresses and recognizable API keys are filtered on a best-effort basis. Names and sensitive details can still appear in free text, and pseudonyms leave the text identifiable in context. OpenAI’s under-18 guidance calls for Zero Data Retention before processing personal data of children under 13 or below the applicable digital consent age. Confirm project enrollment before enabling this mode. The environment flag reflects the operator’s confirmation. Use local rules while ZDR is unavailable. [OpenAI under-18 guidance](https://developers.openai.com/api/docs/guides/safety-checks/under-18-api-guidance)

The adapter uses foreground Responses with Structured Outputs, `store: false`, in-memory prompt caching, and no tools. Standard API abuse-monitoring logs can contain content and are generally retained for up to 30 days, subject to exceptions. Eligible customers can enable ZDR, subject to endpoint and feature limitations. API inputs and outputs are excluded from training by default unless the organization opts in. [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data) · [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs)

Usage logs contain input, cached input, and output token counts. Estimates price all input at the configured input rate, so they can overstate the cost of cached tokens. Requests interrupted before usage is returned may still be billed. Pending jobs retry with backoff, so project budgets and rate limits matter. Switching from local to OpenAI applies to pending and future revisions. Completed local analysis stays complete. [OpenAI pricing](https://openai.com/api/pricing/)

## Reports and limits

The CLI and daily reports use Spanish (Uruguay). JSONL uses stable field names and codes, with Spanish summaries and follow-up suggestions. Evidence excerpts preserve the language of the original message.

Daily Markdown describes captured activity, directions, participant counts, findings, pending analysis and possible collection gaps. JSONL has a coverage row and one row per finding. Evidence contains at most two short excerpts per finding. Confidence describes a tentative interpretation. Empty activity with gaps calls for checking collection health. See the [report schema](docs/report-schema.md).

The event adapter handles text, edits and individual revokes. Statuses, broadcasts, channels, initial history bodies and ambiguous offline append deliveries are excluded. Attachment types are counted without downloading files or retaining captions. View-once and disappearing wrappers are metadata only. Initial sync is used only for supplied identity aliases. History backfill is outside this release. A device can miss messages, especially during downtime. SQLite preserves work already committed locally.

Rules are small English and Spanish phrase lists. Slang, other languages, jokes, quotes and missing context can cause missed signals and false positives. Model interpretations are uncertain. A finding is a prompt for private review. See [architecture](docs/architecture.md) and [privacy and security](docs/privacy-and-security.md).

## Private report panel

[Pasos para ponerlo en funcionamiento en tu servidor](SIGUIENTES-PASOS.md)

The Spanish-language panel serves daily reports and authenticated Markdown uploads at `/waagent`. High-severity findings go to a retryable queue and can notify a private HTTPS webhook from the worker. See [server setup and CloudFront integration](docs/panel-deployment.md) for local testing and deployment on `marcos-lucas.uy/waagent`.

## Checks and troubleshooting

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
npm run security
```

CI runs these on pushes and pull requests. The npm audit step queries the registry across the locked tree and fails at high or critical severity. Review advisories for affected versions and exposure, including development dependencies. Lower-severity advisories still appear in the output. Registry or network errors also fail the step. Upgrade and rerun from the lockfile after reviewing changes.

If `npm ci` rejects the Node version, run `nvm use` and verify `node --version`. If reports show retrying work, verify the selected model, project access, ZDR compatibility, and API budget using the OpenAI project controls. If `command_failed` appears, check filesystem ownership and space, the configured working directory, and concurrent processes. Routine logs include fixed event labels and numeric fields.
