# Operations

## Start, stop and recover

Run commands from the repository root using the pinned Node version. Run `npm ci` and `npm run build` after changing dependencies or source. Use `npm start -- demo` to check the system entirely offline. `npm start -- run` is the local queue worker. It refreshes reports about once a minute and waits five seconds when idle. Stop it with Ctrl-C or SIGTERM. Use one worker per data directory for predictable batch ordering.

`npm start -- analyze` makes a pass through work that is ready. Failed analysis enters exponential backoff from 5 seconds to one hour. A crashed worker’s claims expire after three minutes. Inspect `pending` and `retrying` in the next report. If the problem is API configuration, correct the settings and restart. Switching to local mode processes remaining work with local rules only. API requests that reached the provider before interruption may already have incurred costs.

See the [panel deployment guide](panel-deployment.md) for the optional web process and high-severity webhook.

## Linking and unlinking

`npm start -- link` checks the live-capture gate and currently exits before initiating pairing. Baileys 7.2.1 sends automatic delivery receipts and presence. There is no application-side reconnect loop in this release because live transport is blocked. Synthetic connection events exercise the coverage logic.

To revoke a previously authorized linked device, use **Linked devices** in the WhatsApp app on the primary device, select the session and log it out there. Remove local copies of the revoked device credentials, including backups. Deleting local files alone cannot revoke a WhatsApp session.

## Ingestion gaps

The earliest online checkpoint and connection events populate the coverage report. Disconnects open a possible gap, and reopening capture closes the interval. After an unclean stop the previous heartbeat provides a conservative start for the possible outage. A stale checkpoint also surfaces as a possible gap when the report has no open gap. Excluded append batches and unresolved bulk deletes appear as point markers. An open interval ends at an unknown time. Quiet coverage and a collection outage can coincide, so use the reported intervals when interpreting activity totals.

Initial history sync bodies and ambiguously sourced offline batches are excluded. There is no backfill in this release. A successful processing checkpoint means the app handled the queued revisions it had received locally. WhatsApp history, offline messages, and events missed before the database commit are outside that guarantee.

## Retention, backup and deletion

- The default retention is seven rolling days by message time. Once expired, message text and findings referencing expired messages are removed. Report days expire after their full local-day interval falls outside retention. The partially retained boundary day may be regenerated from a subset of the original data. The worker or `npm start -- prune` applies cleanup and refreshes rendered reports.
- Hashed identity aliases and the pseudonymization key last for the lifetime of the database. Report metadata and closed gap intervals expire with retention. SQLite WAL is checkpointed during cleanup. A failed report refresh can leave old rendered copies until the next successful refresh.
- Back up with SQLite’s official online backup mechanism or stop all app processes cleanly and copy the closed database. For an online backup with the SQLite CLI, run `sqlite3 data/monitor.sqlite ".backup '/path/on/encrypted-volume/monitor.sqlite'"`. Ensure the destination directory is private and keep the backup on encrypted storage. Avoid copying a live SQLite file alone because a WAL may contain committed changes.
- For restoration, stop all app processes and first move the current database and its SQLite sidecar files to a private quarantine directory. Copy the backup into `data/monitor.sqlite`, set owner-only permissions, and run analysis and report commands. Restoring an older copy can repeat previously processed work.
- For complete local deletion, stop app processes, revoke any linked device in WhatsApp, and delete the intended database, SQLite sidecar files, reports, fixture data and any credential stores. `data/` contains app-managed runtime files. Remove exports, backups and snapshots separately. If retiring the integration, remove `.env` and revoke the OpenAI project key.
