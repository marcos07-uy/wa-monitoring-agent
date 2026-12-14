import type { BaileysEventMap } from "baileys";
import type { BaileysEvents } from "./baileys-events.ts";

export function demo(adapter: BaileysEvents, now: number) {
  const direct = "10001@s.whatsapp.net";
  const group = "10001-10002@g.us";
  type Message = BaileysEventMap["messages.upsert"]["messages"][number];
  const rows: Message[] = [
    {
      key: { remoteJid: direct, id: "demo-one", fromMe: false },
      message: { conversation: "¿Querés jugar después de clase?" },
    },
    {
      key: { remoteJid: direct, id: "demo-two", fromMe: true },
      message: { conversation: "Sí, cuando termine los deberes." },
    },
    {
      key: {
        remoteJid: group,
        id: "demo-three",
        participant: "20002@lid",
        fromMe: false,
      },
      message: { conversation: "Nadie te quiere." },
    },
    {
      key: {
        remoteJid: group,
        id: "demo-four",
        participant: "20002@lid",
        fromMe: false,
      },
      message: { conversation: "Todos te odian." },
    },
    {
      key: { remoteJid: direct, id: "demo-five", fromMe: false },
      message: { imageMessage: {} },
    },
  ];
  adapter.start(now - 7000);
  adapter.connection({ connection: "open" }, now - 6000);
  adapter.upsert(
    {
      type: "notify",
      messages: rows.map((row, index) => ({
        ...row,
        messageTimestamp: Math.floor((now - 5000 + index * 1000) / 1000),
      })),
    },
    now - 1000,
  );
  // Refresh text in demo databases created before the Spanish fixtures were added.
  adapter.updates(
    rows.flatMap(({ key, message }) =>
      message?.conversation
        ? [
            {
              key,
              update: {
                message: { editedMessage: { message } },
                messageTimestamp: Math.floor(now / 1000),
              },
            },
          ]
        : [],
    ),
    now,
  );
  adapter.connection({ connection: "close" }, now);
}
