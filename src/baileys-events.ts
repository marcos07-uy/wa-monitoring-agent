import {
  jidNormalizedUser,
  proto,
  type BaileysEventMap,
  type WAMessageKey,
} from "baileys";
import type { Incoming } from "./model.ts";
import type { Storage } from "./storage.ts";

function individual(jid: string) {
  return jid.endsWith("@s.whatsapp.net") || jid.endsWith("@lid");
}

function timestamp(
  value: number | { toNumber(): number } | null | undefined,
  fallback: number,
) {
  const seconds = typeof value === "number" ? value : value?.toNumber();
  const milliseconds = (seconds ?? 0) * 1000;
  return Number.isSafeInteger(milliseconds) &&
    milliseconds > 0 &&
    milliseconds <= fallback + 300_000
    ? milliseconds
    : fallback;
}

function content(
  message: proto.IMessage,
): Pick<Incoming, "kind" | "text"> | undefined {
  if (
    message.protocolMessage ||
    message.reactionMessage ||
    (message.senderKeyDistributionMessage && Object.keys(message).length === 1)
  )
    return;
  if (
    message.viewOnceMessage ||
    message.viewOnceMessageV2 ||
    message.viewOnceMessageV2Extension
  ) {
    return { kind: "view_once", text: "" };
  }
  if (message.ephemeralMessage) return { kind: "ephemeral", text: "" };
  const text = message.conversation ?? message.extendedTextMessage?.text;
  if (typeof text === "string")
    return { kind: "text", text: text.slice(0, 4000) };
  for (const [field, kind] of [
    ["imageMessage", "image"],
    ["videoMessage", "video"],
    ["audioMessage", "audio"],
    ["documentMessage", "document"],
    ["documentWithCaptionMessage", "document"],
    ["stickerMessage", "sticker"],
  ] as const) {
    if (message[field]) return { kind, text: "" };
  }
  return { kind: "unsupported", text: "" };
}

function normalize(
  key: WAMessageKey,
  payload: Pick<Incoming, "kind" | "text">,
  operation: Incoming["operation"],
  time: number,
): Incoming | undefined {
  const chat = jidNormalizedUser(key.remoteJid ?? "");
  const group = chat.endsWith("@g.us");
  if (!key.id || (!group && !individual(chat))) return;
  const chatAlt = jidNormalizedUser(key.remoteJidAlt ?? "");
  const sender = jidNormalizedUser(key.participant ?? "");
  const senderAlt = jidNormalizedUser(key.participantAlt ?? "");
  const sent = key.fromMe === true;
  const participant = sent ? "self" : group ? sender || senderAlt : chat;
  if (group && !sent && !individual(participant)) return;
  const participantAlt = sent ? "" : group ? senderAlt : chatAlt;
  return {
    chat,
    participant,
    group,
    sent,
    ...payload,
    operation,
    time,
    versionTime: time,
    transportId: key.id,
    ...(individual(chatAlt) && !group ? { chatAlt } : {}),
    ...(individual(participantAlt) ? { participantAlt } : {}),
  };
}

export class BaileysEvents {
  readonly #storage: Storage;
  readonly #retentionDays: number;

  constructor(storage: Storage, retentionDays: number) {
    this.#storage = storage;
    this.#retentionDays = retentionDays;
  }

  start(now: number) {
    this.#storage.captureOffline(now, "restart");
  }
  heartbeat(now: number) {
    this.#storage.heartbeat(now);
  }

  connection(event: BaileysEventMap["connection.update"], now: number) {
    if (event.connection === "open") this.#storage.captureOnline(now);
    if (event.connection === "close")
      this.#storage.captureOffline(now, "disconnect");
  }

  history(event: BaileysEventMap["messaging-history.set"]) {
    for (const mapping of event.lidPnMappings ?? []) this.alias(mapping);
  }

  alias({ lid, pn }: BaileysEventMap["lid-mapping.update"]) {
    const first = jidNormalizedUser(lid);
    const second = jidNormalizedUser(pn);
    if (individual(first) && individual(second))
      this.#storage.registerAlias(first, second);
  }

  upsert(event: BaileysEventMap["messages.upsert"], now: number) {
    if (event.type !== "notify" || event.requestId) {
      if (event.messages.length)
        this.#storage.markGap(now, "non_live_batch_excluded");
      return 0;
    }
    const rows = event.messages.flatMap((message) => {
      if (!message.message || message.statusKind) return [];
      const payload = content(message.message);
      if (!payload) return [];
      const row = normalize(
        message.key,
        payload,
        "create",
        timestamp(message.messageTimestamp, now),
      );
      return row ? [row] : [];
    });
    return this.#storage.ingest(rows, now, this.#retentionDays);
  }

  updates(updates: BaileysEventMap["messages.update"], now: number) {
    const rows = updates.flatMap(({ key, update }) => {
      if (update.statusKind) return [];
      const deleted =
        update.message === null &&
        update.messageStubType === proto.WebMessageInfo.StubType.REVOKE;
      const body = update.message?.editedMessage?.message;
      if (!deleted && !body) return [];
      const payload = deleted
        ? { kind: "deleted", text: "" }
        : body && content(body);
      if (!payload) return [];
      const row = normalize(
        key,
        payload,
        deleted ? "delete" : "edit",
        timestamp(update.messageTimestamp, now),
      );
      return row ? [row] : [];
    });
    return this.#storage.ingest(rows, now, this.#retentionDays);
  }

  deletes(event: BaileysEventMap["messages.delete"], now: number) {
    if (!("keys" in event)) {
      this.#storage.markGap(now, "bulk_delete_unresolved");
      return 0;
    }
    const rows = event.keys.flatMap((key) => {
      const row = normalize(key, { kind: "deleted", text: "" }, "delete", now);
      return row ? [row] : [];
    });
    return this.#storage.ingest(rows, now, this.#retentionDays);
  }
}
