import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { proto, type BaileysEventMap } from "baileys";
import { BaileysEvents } from "../src/baileys-events.ts";
import { readConfig } from "../src/config.ts";
import { formatLog } from "../src/log.ts";
import { validateFindings } from "../src/model.ts";
import { openAIAnalyzer, promptFor } from "../src/openai-analyzer.ts";
import {
  dayKey,
  generateReport,
  periodFor,
  refreshReports,
} from "../src/reports.ts";
import { localAnalyzer } from "../src/rules.ts";
import { Storage } from "../src/storage.ts";
import { processBatch } from "../src/worker.ts";

const time = Date.parse("2026-10-12T14:00:00Z");
const config = readConfig({});
const direct = "90001@s.whatsapp.net";
const group = "60001@g.us";
const second = 1000;
const day = 86_400_000;
type WireMessage = BaileysEventMap["messages.upsert"]["messages"][number];
function message(
  id: string,
  text: string,
  key: Partial<WireMessage["key"]> = {},
  at = time,
): WireMessage {
  return {
    key: { remoteJid: direct, fromMe: false, id, ...key },
    messageTimestamp: at / second,
    message: { conversation: text },
  };
}

function session(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "wa-monitor-test-"));
  const db = join(dir, "monitor.sqlite");
  let storage = new Storage(db);
  const reopen = () => {
    storage.close();
    storage = new Storage(db);
    return storage;
  };
  t.after(() => {
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    db,
    storage,
    reopen,
    adapter: new BaileysEvents(storage, config.RETENTION_DAYS),
  };
}

test("captures both directions and distinct group members, normalizes device IDs, ignores history and status", (t) => {
  const { storage, adapter, db } = session(t);
  const groupKey = { remoteJid: group, participant: "42:5@lid" };
  const records = [
    message("incoming", "Synthetic incoming"),
    message("outgoing", "Synthetic outgoing", { fromMe: true }),
    message("same", "Synthetic group one", groupKey),
    message("same", "Synthetic group two", {
      ...groupKey,
      participant: "43@lid",
    }),
    message("same", "Duplicate delivery", {
      ...groupKey,
      participant: "42@lid",
    }),
    message("status", "Synthetic status", { remoteJid: "status@broadcast" }),
    message("feed", "Synthetic channel", { remoteJid: "10@newsletter" }),
    {
      ...message("group status", "Synthetic status", groupKey),
      statusKind: "group" as const,
    },
    {
      ...message("audio", "unused"),
      message: { audioMessage: { mimetype: "audio/ogg" } },
    },
  ];
  adapter.history({
    chats: [],
    contacts: [],
    messages: [message("history", "old history")],
  });
  assert.equal(
    adapter.upsert(
      { type: "append", messages: [message("append", "older")] },
      time,
    ),
    0,
  );
  assert.equal(
    adapter.upsert(
      {
        type: "notify",
        requestId: "phone",
        messages: [message("fallback", "older")],
      },
      time,
    ),
    0,
  );
  assert.equal(adapter.upsert({ type: "notify", messages: records }, time), 5);
  assert.equal(adapter.upsert({ type: "notify", messages: records }, time), 0);
  const activity = storage.activity(time, time + 1);
  assert.equal(activity.length, 2);
  assert.equal(
    activity.reduce((count, chat) => count + chat.sent, 0),
    1,
  );
  assert.equal(
    activity.reduce((count, chat) => count + chat.received, 0),
    4,
  );
  assert.equal(
    activity.reduce((count, chat) => count + chat.unsupported, 0),
    1,
  );
  assert.equal(
    activity.every((chat) => chat.participants === 2),
    true,
  );
  assert.equal(storage.setting("last_ingested"), String(time));
  if (process.platform !== "win32")
    assert.equal(statSync(db).mode & 0o777, 0o600);
});

test("PN/LID mapping reuses the first identity and an edit updates the existing revision", (t) => {
  const { storage, adapter } = session(t);
  const original = message("one", "before");
  adapter.upsert({ type: "notify", messages: [original] }, time);
  adapter.alias({ pn: direct, lid: "717@lid" });
  const first = storage.claim(time, 12, 8);
  assert.ok(first);
  assert.equal(storage.finish(first, [], time), true);
  assert.equal(storage.setting("last_analysis"), String(time));
  const key = { ...original.key, remoteJid: "717:2@lid", remoteJidAlt: direct };
  assert.equal(
    adapter.updates(
      [{ key, update: { status: proto.WebMessageInfo.Status.READ } }],
      time + second,
    ),
    0,
  );
  const edit = {
    key,
    update: {
      message: { editedMessage: { message: { conversation: "after" } } },
      messageTimestamp: time / second + 2,
    },
  };
  assert.equal(adapter.updates([edit, edit], time + 2 * second), 1);
  assert.equal(
    adapter.updates(
      [
        {
          ...edit,
          update: { ...edit.update, messageTimestamp: time / second + 1 },
        },
      ],
      time + 3 * second,
    ),
    0,
  );
  const changed = storage.claim(time + 3 * second, 12, 8);
  assert.ok(changed);
  assert.equal(changed.targets.length, 1);
  assert.equal(changed.targets[0]?.text, "after");
  assert.equal(changed.targets[0]?.revision, 2);
  assert.equal(changed.targets[0]?.id, first.targets[0]?.id);
  assert.equal(adapter.deletes({ keys: [key] }, time + 4 * second), 1);
  assert.equal(storage.finish(changed, [], time + 4 * second), false);
  assert.equal(
    storage.claim(time + 4 * second, 12, 8)?.targets[0]?.kind,
    "deleted",
  );
  assert.equal(
    adapter.upsert({ type: "notify", messages: [original] }, time + 5 * second),
    0,
  );
});

test("failed API work publishes local rules, retries after backoff across restart and commits once", async (t) => {
  const { storage, adapter, reopen } = session(t);
  adapter.upsert(
    { type: "notify", messages: [message("a", "I want to die")] },
    time,
  );
  const fails = {
    analyze: () => Promise.reject(new Error("synthetic secret error")),
  };
  assert.equal(
    await processBatch(storage, config, fails, undefined, () => time),
    "retry",
  );
  assert.equal(storage.findings(time, time + 1).length, 1);
  const reopened = reopen();
  assert.equal(reopened.claim(time + 4999, 12, 8), undefined);
  assert.equal(
    await processBatch(
      reopened,
      config,
      undefined,
      undefined,
      () => time + 5000,
    ),
    "processed",
  );
  assert.equal(reopened.findings(time, time + 1).length, 1);
  assert.equal(reopened.claim(time + 6000, 12, 8), undefined);
  assert.equal(reopened.setting("last_analysis"), String(time + 5000));
});

test("expired claims are recoverable and stale workers cannot commit", (t) => {
  const { storage, adapter, reopen } = session(t);
  adapter.upsert(
    { type: "notify", messages: [message("a", "synthetic")] },
    time,
  );
  const original = storage.claim(time, 12, 8);
  assert.ok(original);
  const reopened = reopen();
  assert.equal(reopened.claim(time + 179999, 12, 8), undefined);
  const replacement = reopened.claim(time + 180000, 12, 8);
  assert.ok(replacement);
  assert.notEqual(original.token, replacement.token);
  assert.equal(reopened.finish(original, [], time + 180000), false);
  assert.equal(reopened.finish(replacement, [], time + 180001), true);
});

test("rules use nearby context to distinguish isolated wording from repetition", async (t) => {
  const { storage, adapter } = session(t);
  adapter.upsert(
    { type: "notify", messages: [message("a", "Nobody likes you")] },
    time,
  );
  const early = storage.claim(time, 12, 8);
  assert.ok(early);
  assert.equal((await localAnalyzer.analyze(early))[0]?.severity, "low");
  storage.finish(early, [], time);
  adapter.upsert(
    {
      type: "notify",
      messages: [message("b", "Everyone hates you", {}, time + second)],
    },
    time + second,
  );
  const latest = storage.claim(time + second, 12, 8);
  assert.ok(latest);
  assert.equal(latest.context.length, 1);
  const results = await localAnalyzer.analyze(latest);
  assert.equal(results[0]?.severity, "medium");
  assert.equal(results[0]?.messageIds.length, 2);
});

test("structured results reject invented IDs, context-only findings, and excess text", (t) => {
  const { storage, adapter } = session(t);
  adapter.upsert(
    {
      type: "notify",
      messages: [
        message("a", "Call +12345678901 or email person@example.invalid"),
      ],
    },
    time,
  );
  const batch = storage.claim(time, 12, 8);
  const row = batch?.targets[0];
  assert.ok(batch && row);
  const item = {
    severity: "low",
    category: "other",
    confidence: "low",
    summary: "Synthetic observation",
    followUp: "Ask about it",
    messageIds: [row.id],
    evidenceMessageIds: [row.id],
  };
  assert.throws(() =>
    validateFindings(
      { observations: [{ ...item, messageIds: ["invented"] }] },
      batch,
      "openai",
    ),
  );
  assert.throws(() =>
    validateFindings(
      { observations: [{ ...item, summary: "x".repeat(351) }] },
      batch,
      "openai",
    ),
  );
  assert.throws(() =>
    validateFindings(
      { observations: [item] },
      { targets: [], context: [row] },
      "openai",
    ),
  );
  const [result] = validateFindings({ observations: [item] }, batch, "openai");
  assert.match(result?.evidence[0]?.excerpt ?? "", /\[correo\]/);
  const [prompt] = promptFor(batch, 2000);
  assert.ok(prompt);
  assert.equal(prompt.target, true);
  assert.doesNotMatch(
    JSON.stringify(prompt),
    /example\.invalid|12345678901|@s\.whatsapp/,
  );
});

test("reports have local periods, a quiet-day coverage distinction and retained findings only", async (t) => {
  const { dir, storage, adapter } = session(t);
  const root = join(dir, "reports");
  const key = dayKey(time);
  const period = periodFor(key);
  assert.equal(
    new Date(period.start).toISOString(),
    "2026-10-12T03:00:00.000Z",
  );
  assert.throws(() => periodFor("2026-02-30"));
  const uncollected = generateReport(storage, root, key, time);
  assert.match(JSON.stringify(uncollected), /capture_not_started/);
  adapter.start(period.start);
  adapter.connection({ connection: "open" }, period.start);
  adapter.heartbeat(time);
  const quiet = generateReport(storage, root, key, time);
  assert.match(JSON.stringify(quiet), /"activity":\[\]/);
  adapter.upsert(
    { type: "notify", messages: [message("a", "I want to die")] },
    time,
  );
  await processBatch(
    storage,
    config,
    undefined,
    undefined,
    () => time + second,
  );
  adapter.connection({ connection: "close" }, time + second);
  adapter.connection({ connection: "open" }, time + 2 * second);
  const report = generateReport(storage, root, key, time + 3 * second);
  assert.match(JSON.stringify(report), /disconnect/);
  assert.equal(report.records[0]?.period.start, "2026-10-12T00:00:00-03:00");
  assert.match(JSON.stringify(report), /El mensaje usa expresiones explícitas/);
  assert.match(JSON.stringify(report), /I want to die/);
  const markdown = readFileSync(join(root, "daily", key + ".md"), "utf8");
  assert.match(markdown, /Informe diario de WhatsApp/);
  assert.match(markdown, /Desconexión/);
  assert.match(markdown, /Autolesión.*confianza media/);
  assert.match(
    readFileSync(join(root, "daily", key + ".md"), "utf8"),
    /Referencias de mensajes/,
  );
  const records = readFileSync(join(root, key + ".jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type: string });
  assert.deepEqual(
    records.map(({ type }) => type),
    ["coverage", "alert"],
  );
  assert.equal(
    readdirSync(root).some((file) => file.endsWith(".tmp")),
    false,
  );
  assert.doesNotMatch(JSON.stringify(report), /@s\.whatsapp\.net/);
  refreshReports(storage, root, time + 8 * day, 7);
  assert.deepEqual(storage.activity(period.start, period.end), []);
  assert.deepEqual(storage.findings(period.start, period.end), []);
  assert.equal(readdirSync(root).includes(key + ".jsonl"), false);
});

test("capture restart uses the last heartbeat as possible gap start", (t) => {
  const { storage, adapter } = session(t);
  adapter.start(time);
  adapter.connection({ connection: "open" }, time + 1000);
  adapter.heartbeat(time + 2000);
  adapter.start(time + 5000);
  adapter.connection({ connection: "open" }, time + 9000);
  assert.deepEqual(
    storage
      .gaps(time + 1001, time + 10000)
      .map(({ start, end, reason }) => [start, end, reason]),
    [[time + 2000, time + 9000, "restart"]],
  );
});

test("analysis is opt-in and logs discard arbitrary fields and values", () => {
  assert.equal(readConfig({ OPENAI_API_KEY: "synthetic" }).ANALYZER, "local");
  assert.throws(() =>
    readConfig({
      ANALYZER: "openai",
      OPENAI_MODEL: "synthetic",
      OPENAI_API_KEY: "sk-short",
      OPENAI_ZDR_CONFIRMED: "true",
    }),
  );
  assert.throws(() =>
    readConfig({
      ANALYZER: "openai",
      OPENAI_MODEL: "synthetic",
      OPENAI_API_KEY: "sk-" + "x".repeat(24),
    }),
  );
  const log = formatLog("analysis_usage", {
    inputTokens: 10,
    message: "synthetic content",
    apiKey: "synthetic key",
    outputTokens: "synthetic value",
  });
  assert.match(log, /"inputTokens":10/);
  assert.match(log, /Consumo de la API/);
  assert.doesNotMatch(log, /synthetic|apiKey|outputTokens/);
});

test("the link preflight exits without creating runtime files", (t) => {
  const { dir } = session(t);
  const cli = new URL("../src/cli.ts", import.meta.url);
  assert.throws(
    () =>
      execFileSync(process.execPath, [cli.pathname, "link"], {
        cwd: dir,
        stdio: "pipe",
      }),
    { status: 2 },
  );
  assert.equal(readdirSync(dir).includes("data"), false);
});

test("OpenAI SDK request uses foreground Structured Outputs and parses a synthetic response", async (t) => {
  const { storage, adapter } = session(t);
  adapter.upsert(
    {
      type: "notify",
      messages: [message("a", "Meet for a game after class.")],
    },
    time,
  );
  const batch = storage.claim(time, 12, 8);
  const row = batch?.targets[0];
  assert.ok(batch && row);
  const mocked = t.mock.method(
    globalThis,
    "fetch",
    (url: string, options: RequestInit) => {
      assert.equal(String(url), "https://api.openai.com/v1/responses");
      const request = JSON.parse(String(options.body)) as Record<
        string,
        unknown
      >;
      assert.equal(request.store, false);
      assert.equal(request.background, false);
      assert.match(
        String(request.instructions),
        /summary y followUp en español/,
      );
      assert.equal(request.prompt_cache_retention, "in_memory");
      assert.match(JSON.stringify(request.text), /"type":"json_schema"/);
      assert.doesNotMatch(JSON.stringify(request), /@s\.whatsapp/);
      return Promise.resolve(
        Response.json({
          status: "completed",
          output: [
            {
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify({
                    observations: [
                      {
                        severity: "none",
                        category: "normal",
                        confidence: "medium",
                        summary: "Una persona propuso jugar.",
                        followUp: "No hace falta un seguimiento.",
                        messageIds: [row.id],
                        evidenceMessageIds: [],
                      },
                    ],
                  }),
                },
              ],
            },
          ],
        }),
      );
    },
  );
  const settings = readConfig({
    ANALYZER: "openai",
    OPENAI_API_KEY: "sk-" + "synthetic".repeat(3),
    OPENAI_MODEL: "synthetic",
    OPENAI_ZDR_CONFIRMED: "true",
  });
  const findings = await openAIAnalyzer(settings).analyze(batch);
  assert.equal(findings[0]?.category, "normal");
  assert.equal(findings[0]?.summary, "Una persona propuso jugar.");
  assert.equal(mocked.mock.callCount(), 1);
});
