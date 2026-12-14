import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BaileysEvents } from "../src/baileys-events.ts";
import { readConfig } from "../src/config.ts";
import {
  deliverNotification,
  readNotificationConfig,
} from "../src/notifications.ts";
import { dayKey } from "../src/reports.ts";
import { Storage } from "../src/storage.ts";
import { processBatch } from "../src/worker.ts";

test("high severity queues a private, deduplicated webhook with retry across restart", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "wa-notification-"));
  const path = join(root, "monitor.sqlite");
  let storage = new Storage(path);
  t.after(() => {
    storage.close();
    rmSync(root, { recursive: true, force: true });
  });
  const config = readConfig({});
  const adapter = new BaileysEvents(storage, config.RETENTION_DAYS);
  const time = Date.parse("2026-12-14T15:00:00Z");
  adapter.upsert(
    {
      type: "notify",
      messages: [
        {
          key: { remoteJid: "9001@s.whatsapp.net", id: "one", fromMe: false },
          message: { conversation: "Nadie te quiere" },
        },
      ],
    },
    time,
  );
  await processBatch(storage, config, undefined, undefined, () => time);
  assert.equal(storage.claimNotification(time), undefined);
  adapter.upsert(
    {
      type: "notify",
      messages: [
        {
          key: { remoteJid: "9001@s.whatsapp.net", id: "two", fromMe: false },
          message: { conversation: "Quiero morirme" },
        },
      ],
    },
    time + 1000,
  );
  await processBatch(storage, config, undefined, undefined, () => time + 1000);
  const notifications = readNotificationConfig({
    ALERT_WEBHOOK_URL: "https://relay.example.invalid/notify",
    PANEL_ORIGIN: "https://marcos-lucas.uy",
    ALERT_WEBHOOK_TOKEN: "x".repeat(32),
  });
  assert.ok(notifications);
  assert.equal(readNotificationConfig({}), undefined);
  let dispatched: RequestInit | undefined;
  let report: string | undefined;
  const failure: typeof fetch = async (_url, request) => {
    dispatched = request;
    report = readFileSync(join(root, "daily", dayKey(time) + ".md"), "utf8");
    return new Response(null, { status: 503 });
  };
  assert.equal(
    await deliverNotification(
      storage,
      root,
      notifications,
      undefined,
      failure,
      () => time + 1000,
    ),
    true,
  );
  assert.ok(dispatched);
  const headers = new Headers(dispatched.headers);
  assert.equal(headers.get("authorization"), "Bearer " + "x".repeat(32));
  assert.equal(dispatched.redirect, "error");
  const id = headers.get("idempotency-key") ?? "";
  assert.match(id, /^[a-f0-9]{32}$/);
  assert.match(report ?? "", /Autolesión/);
  assert.match(
    String(dispatched.body),
    /https:\/\/marcos-lucas\.uy\/waagent\/informe\//,
  );
  assert.doesNotMatch(
    String(dispatched.body),
    /Quiero morirme|s\.whatsapp\.net|9001/,
  );
  storage.close();
  storage = new Storage(path);
  const success: typeof fetch = async (_url, request) => {
    assert.equal(new Headers(request?.headers).get("idempotency-key"), id);
    return new Response(null, { status: 204 });
  };
  assert.equal(
    await deliverNotification(
      storage,
      root,
      notifications,
      undefined,
      success,
      () => time + 15_999,
    ),
    false,
  );
  assert.equal(
    await deliverNotification(
      storage,
      root,
      notifications,
      undefined,
      success,
      () => time + 16_000,
    ),
    true,
  );
  assert.equal(
    await deliverNotification(
      storage,
      root,
      notifications,
      undefined,
      success,
      () => time + 60_000,
    ),
    false,
  );
});
