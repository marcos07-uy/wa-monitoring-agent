import { DatabaseSync } from "node:sqlite";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { privateFile } from "./files.ts";
import type { Batch, Finding, Incoming, Message } from "./model.ts";

const day = 86_400_000;
const migration = `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE aliases (alias TEXT PRIMARY KEY, identity TEXT NOT NULL) STRICT;
  CREATE TABLE messages (
    id TEXT PRIMARY KEY, chat TEXT NOT NULL, participant TEXT NOT NULL,
    group_chat INTEGER NOT NULL, sent INTEGER NOT NULL, time INTEGER NOT NULL,
    seen INTEGER NOT NULL, version_time INTEGER NOT NULL, operation TEXT NOT NULL,
    kind TEXT NOT NULL, text TEXT NOT NULL, revision INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, ready_at INTEGER NOT NULL DEFAULT 0,
    lease TEXT, lease_until INTEGER, analyzed_at INTEGER
  ) STRICT;
  CREATE INDEX messages_queue ON messages(analyzed_at, ready_at, seen);
  CREATE INDEX messages_context ON messages(chat, time);
  CREATE TABLE findings (
    id TEXT PRIMARY KEY, chat TEXT NOT NULL, time INTEGER NOT NULL,
    analyzed_at INTEGER NOT NULL, payload TEXT NOT NULL
  ) STRICT;
  CREATE TABLE finding_targets (
    finding TEXT NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
    message TEXT NOT NULL, PRIMARY KEY(finding, message)
  ) STRICT;
  CREATE INDEX finding_message ON finding_targets(message);
  CREATE TABLE gaps (id INTEGER PRIMARY KEY, start INTEGER NOT NULL, end INTEGER, reason TEXT NOT NULL) STRICT;
  CREATE TABLE report_runs (day TEXT PRIMARY KEY, generated INTEGER NOT NULL) STRICT;
  PRAGMA user_version = 1;
`;

const notificationMigration = `
  CREATE TABLE notifications (
    id TEXT PRIMARY KEY REFERENCES findings(id) ON DELETE CASCADE,
    ready_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
    lease TEXT, lease_until INTEGER, delivered_at INTEGER
  ) STRICT;
  CREATE INDEX notifications_dispatch ON notifications(delivered_at, ready_at);
  PRAGMA user_version = 2;
`;
export type Notification = {
  id: string;
  time: number;
  attempts: number;
  lease: string;
};

type Claim = Batch & { token: string };
type Gap = { start: number; end: number | null; reason: string };
type Activity = {
  chat: string;
  sent: number;
  received: number;
  unsupported: number;
  pending: number;
  retrying: number;
  deleted: number;
  participants: number;
  participantIds: string[];
  chatType: "direct" | "group";
};

export class Storage {
  readonly #db: DatabaseSync;
  readonly #secret: string;

  constructor(path: string) {
    if (path !== ":memory:" && existsSync(path)) privateFile(path);
    this.#db = new DatabaseSync(path);
    try {
      if (path !== ":memory:") privateFile(path);
      this.#db.exec(
        "PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON",
      );
      this.transaction(() => {
        const version = this.#db
          .prepare("PRAGMA user_version")
          .get()?.user_version;
        if (version === 0) this.#db.exec(migration);
        else if (version !== 1 && version !== 2)
          throw new Error("Unsupported database version");
        if (version === 0 || version === 1)
          this.#db.exec(notificationMigration);
        this.#db
          .prepare("INSERT OR IGNORE INTO settings VALUES ('secret', ?)")
          .run(randomBytes(32).toString("hex"));
      });
      this.#secret = this.setting("secret") ?? "";
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }

  close() {
    this.#db.close();
  }

  transaction<T>(work: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  setting(key: string) {
    return this.#db.prepare("SELECT value FROM settings WHERE key=?").get(key)
      ?.value as string | undefined;
  }

  #set(key: string, value: string) {
    this.#db
      .prepare(
        "INSERT INTO settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(key, value);
  }

  #hash(namespace: string, ...values: string[]) {
    return createHmac("sha256", this.#secret)
      .update(JSON.stringify([namespace, ...values]))
      .digest("hex")
      .slice(0, 32);
  }

  #identity(raw: string, alternate?: string) {
    const aliases = [...new Set([raw, ...(alternate ? [alternate] : [])])].map(
      (value) => this.#hash("identity", value),
    );
    const select = this.#db.prepare(
      "SELECT identity FROM aliases WHERE alias=?",
    );
    const primary = aliases[0] ?? "";
    const identity =
      aliases
        .map((alias) => select.get(alias)?.identity as string | undefined)
        .find(Boolean) ?? primary;
    const insert = this.#db.prepare(
      "INSERT OR IGNORE INTO aliases VALUES (?,?)",
    );
    for (const alias of aliases) insert.run(alias, identity);
    return identity;
  }

  registerAlias(first: string, second: string) {
    this.transaction(() => this.#identity(first, second));
  }

  ingest(events: Incoming[], now: number, retentionDays: number) {
    return this.transaction(() => {
      let changes = 0;
      for (const event of events) {
        if (event.time < now - retentionDays * day) continue;
        const chat = this.#identity(event.chat, event.chatAlt);
        const participant = this.#identity(
          event.participant,
          event.participantAlt,
        );
        const id = this.#hash(
          "message",
          chat,
          event.transportId,
          event.group ? participant : "",
        );
        const previous = this.#db
          .prepare("SELECT * FROM messages WHERE id=?")
          .get(id) as
          | (Message & { operation: string; version_time: number })
          | undefined;
        if (previous && event.operation === "create") {
          if (previous.operation !== "create" && event.time < previous.time) {
            this.#db
              .prepare("UPDATE messages SET time=? WHERE id=?")
              .run(event.time, id);
            this.#db
              .prepare(
                "DELETE FROM findings WHERE id IN (SELECT finding FROM finding_targets WHERE message=?)",
              )
              .run(id);
            this.#db
              .prepare(
                "UPDATE messages SET revision=revision+1, analyzed_at=NULL, attempts=0, ready_at=0, lease=NULL, lease_until=NULL WHERE id=?",
              )
              .run(id);
            changes++;
          }
          continue;
        }
        if (previous?.operation === "delete") continue;
        if (previous && event.operation === "edit") {
          if (event.versionTime < previous.version_time) continue;
          if (previous.text === event.text && previous.kind === event.kind) {
            this.#db
              .prepare("UPDATE messages SET version_time=? WHERE id=?")
              .run(event.versionTime, id);
            continue;
          }
        }
        this.#db
          .prepare(
            `
          INSERT INTO messages (id, chat, participant, group_chat, sent, time, seen, version_time, operation, kind, text, revision)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,1)
          ON CONFLICT(id) DO UPDATE SET seen=excluded.seen, version_time=excluded.version_time,
          operation=excluded.operation, kind=excluded.kind, text=excluded.text, revision=revision+1,
          attempts=0, ready_at=0, lease=NULL, lease_until=NULL, analyzed_at=NULL
        `,
          )
          .run(
            id,
            chat,
            participant,
            Number(event.group),
            Number(event.sent),
            event.time,
            now,
            event.versionTime,
            event.operation,
            event.kind,
            event.text,
          );
        if (previous)
          this.#db
            .prepare(
              "DELETE FROM findings WHERE id IN (SELECT finding FROM finding_targets WHERE message=?)",
            )
            .run(id);
        changes++;
      }
      if (events.length) this.#set("last_ingested", String(now));
      return changes;
    });
  }

  claim(now: number, size: number, contextSize: number): Claim | undefined {
    return this.transaction(() => {
      const where =
        "analyzed_at IS NULL AND ready_at<=? AND (lease_until IS NULL OR lease_until<=?)";
      const first = this.#db
        .prepare(
          `SELECT chat,time FROM messages WHERE ${where} ORDER BY seen,time,id LIMIT 1`,
        )
        .get(now, now);
      if (!first) return;
      const targets = this.#db
        .prepare(
          `SELECT * FROM messages WHERE ${where} AND chat=? AND time BETWEEN ? AND ?
        ORDER BY time,id LIMIT ?`,
        )
        .all(
          now,
          now,
          String(first.chat),
          Number(first.time) - 3_600_000,
          Number(first.time) + 3_600_000,
          size,
        ) as unknown as Message[];
      const token = randomUUID();
      const take = this.#db.prepare(
        "UPDATE messages SET lease=?, lease_until=? WHERE id=?",
      );
      for (const target of targets) take.run(token, now + 180_000, target.id);
      const context = this.#db
        .prepare(
          `SELECT * FROM messages WHERE chat=? AND kind!='deleted'
        AND (lease IS NULL OR lease!=?) AND time BETWEEN ? AND ?
        ORDER BY abs(time-?), id LIMIT ?`,
        )
        .all(
          String(first.chat),
          token,
          Number(first.time) - 3_600_000,
          Number(first.time) + 3_600_000,
          Number(first.time),
          contextSize,
        ) as unknown as Message[];
      return { token, targets, context };
    });
  }

  #persistFindings(claim: Claim, findings: Finding[], now: number) {
    const first = claim.targets[0];
    if (!first) return;
    const referenced = [...claim.targets, ...claim.context];
    for (const finding of findings) {
      const evidenceRows = referenced.filter((row) =>
        finding.messageIds.includes(row.id),
      );
      const current = this.#db.prepare(
        "SELECT 1 FROM messages WHERE id=? AND revision=?",
      );
      if (!evidenceRows.every((row) => current.get(row.id, row.revision)))
        continue;
      const targets = claim.targets.filter((row) =>
        finding.messageIds.includes(row.id),
      );
      if (!targets.length) continue;
      const id = this.#hash(
        "finding",
        finding.source,
        finding.category,
        finding.summary,
        ...targets.map((row) => row.id + ":" + row.revision),
      );
      const time = Math.max(...targets.map((row) => row.time));
      this.#db
        .prepare("INSERT OR IGNORE INTO findings VALUES (?,?,?,?,?)")
        .run(id, first.chat, time, now, JSON.stringify(finding));
      if (finding.severity === "high") {
        this.#db
          .prepare(
            "INSERT OR IGNORE INTO notifications(id,ready_at) VALUES (?,?)",
          )
          .run(id, now);
      }
      for (const row of evidenceRows)
        this.#db
          .prepare("INSERT OR IGNORE INTO finding_targets VALUES (?,?)")
          .run(id, row.id);
    }
  }

  finish(claim: Claim, findings: Finding[], now: number) {
    return this.transaction(() => {
      const owns = this.#db.prepare(
        "SELECT 1 FROM messages WHERE id=? AND revision=? AND lease=?",
      );
      if (
        !claim.targets.every((row) =>
          owns.get(row.id, row.revision, claim.token),
        )
      ) {
        this.#db
          .prepare(
            "UPDATE messages SET lease=NULL, lease_until=NULL WHERE lease=?",
          )
          .run(claim.token);
        return false;
      }
      this.#persistFindings(claim, findings, now);
      this.#db
        .prepare(
          "UPDATE messages SET analyzed_at=?, lease=NULL, lease_until=NULL WHERE lease=?",
        )
        .run(now, claim.token);
      this.#set("last_analysis", String(now));
      return true;
    });
  }

  fail(claim: Claim, now: number, localFindings: Finding[] = []) {
    const retry = this.#db.prepare(
      "UPDATE messages SET attempts=attempts+1, ready_at=?, lease=NULL,lease_until=NULL WHERE id=? AND lease=?",
    );
    this.transaction(() => {
      const owns = this.#db.prepare(
        "SELECT 1 FROM messages WHERE id=? AND revision=? AND lease=?",
      );
      if (
        claim.targets.every((row) =>
          owns.get(row.id, row.revision, claim.token),
        )
      ) {
        this.#persistFindings(claim, localFindings, now);
      }
      for (const row of claim.targets)
        retry.run(
          now + Math.min(3_600_000, 5000 * 2 ** Math.min(row.attempts, 10)),
          row.id,
          claim.token,
        );
    });
  }

  release(claim: Claim) {
    this.#db
      .prepare("UPDATE messages SET lease=NULL, lease_until=NULL WHERE lease=?")
      .run(claim.token);
  }

  captureOffline(now: number, reason: string) {
    this.transaction(() => {
      const open = this.#db
        .prepare("SELECT id FROM gaps WHERE end IS NULL")
        .get();
      if (!open) {
        const heartbeat = this.setting("heartbeat");
        const start =
          reason === "restart" && heartbeat
            ? Math.min(now, Number(heartbeat))
            : now;
        this.#db
          .prepare("INSERT INTO gaps(start,reason) VALUES (?,?)")
          .run(start, reason);
      }
      this.#set("capture", "offline");
    });
  }

  captureOnline(now: number) {
    this.transaction(() => {
      this.#db.prepare("UPDATE gaps SET end=? WHERE end IS NULL").run(now);
      this.#set("capture", "online");
      if (!this.setting("first_online")) this.#set("first_online", String(now));
      this.heartbeat(now);
    });
  }

  heartbeat(now: number) {
    this.#set("heartbeat", String(now));
  }

  markGap(now: number, reason: string) {
    this.#db
      .prepare("INSERT INTO gaps(start,end,reason) VALUES (?,?,?)")
      .run(now, now, reason);
  }

  activity(start: number, end: number): Activity[] {
    const rows = this.#db
      .prepare(
        `SELECT chat, sum(sent) AS sent, count(*)-sum(sent) AS received,
      sum(kind NOT IN ('text','deleted')) AS unsupported, sum(kind='deleted') AS deleted,
      sum(analyzed_at IS NULL) AS pending, sum(analyzed_at IS NULL AND attempts>0) AS retrying,
      count(DISTINCT participant) AS participants, json_group_array(DISTINCT participant ORDER BY participant) AS ids,
      CASE max(group_chat) WHEN 1 THEN 'group' ELSE 'direct' END AS chatType
      FROM messages WHERE time>=? AND time<? GROUP BY chat ORDER BY chat`,
      )
      .all(start, end) as unknown as (Omit<Activity, "participantIds"> & {
      ids: string;
    })[];
    return rows.map(({ ids, ...activity }) => ({
      ...activity,
      participantIds: JSON.parse(ids) as string[],
    }));
  }

  findings(start: number, end: number) {
    return this.#db
      .prepare(
        "SELECT * FROM findings WHERE time>=? AND time<? ORDER BY time,id",
      )
      .all(start, end)
      .map((row) => ({
        id: String(row.id),
        chat: String(row.chat),
        time: Number(row.time),
        analyzedAt: Number(row.analyzed_at),
        finding: JSON.parse(String(row.payload)) as Finding,
      }));
  }

  claimNotification(now: number): Notification | undefined {
    return this.transaction(() => {
      const row = this.#db
        .prepare(
          `
        SELECT n.id, n.attempts, f.time FROM notifications n JOIN findings f ON f.id=n.id
        WHERE delivered_at IS NULL AND ready_at<=? AND (lease_until IS NULL OR lease_until<=?)
        ORDER BY ready_at,n.id LIMIT 1`,
        )
        .get(now, now);
      if (!row) return;
      const lease = randomUUID();
      this.#db
        .prepare("UPDATE notifications SET lease=?,lease_until=? WHERE id=?")
        .run(lease, now + 60_000, String(row.id));
      return {
        id: String(row.id),
        time: Number(row.time),
        attempts: Number(row.attempts),
        lease,
      };
    });
  }

  finishNotification(job: Notification, now: number, delivered: boolean) {
    const statement = delivered
      ? this.#db.prepare(
          "UPDATE notifications SET delivered_at=?,lease=NULL,lease_until=NULL WHERE id=? AND lease=?",
        )
      : this.#db.prepare(
          "UPDATE notifications SET ready_at=?,attempts=attempts+1,lease=NULL,lease_until=NULL WHERE id=? AND lease=?",
        );
    const next = delivered
      ? now
      : now + Math.min(3_600_000, 15_000 * 2 ** Math.min(job.attempts, 8));
    statement.run(next, job.id, job.lease);
  }

  gaps(start: number, end: number): Gap[] {
    return this.#db
      .prepare(
        "SELECT start,end,reason FROM gaps WHERE start<? AND (end IS NULL OR end>=?) ORDER BY start",
      )
      .all(end, start) as unknown as Gap[];
  }

  reportRun(dayKey: string, now: number) {
    this.#db
      .prepare(
        "INSERT INTO report_runs VALUES (?,?) ON CONFLICT(day) DO UPDATE SET generated=excluded.generated",
      )
      .run(dayKey, now);
  }

  forgetReportRun(dayKey: string) {
    this.#db.prepare("DELETE FROM report_runs WHERE day=?").run(dayKey);
  }

  prune(now: number, days: number) {
    this.transaction(() => {
      const cutoff = now - days * day;
      this.#db
        .prepare(
          "DELETE FROM findings WHERE time<? OR id IN (SELECT finding FROM finding_targets JOIN messages ON message=messages.id WHERE messages.time<?)",
        )
        .run(cutoff, cutoff);
      this.#db.prepare("DELETE FROM messages WHERE time<?").run(cutoff);
      this.#db.prepare("DELETE FROM gaps WHERE end<?").run(cutoff);
    });
    this.#db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }
}
