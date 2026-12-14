import { existsSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { atomicWrite, privateDirectory } from "./files.ts";
import type { Finding } from "./model.ts";
import type { Storage } from "./storage.ts";

export const timezone = "America/Montevideo";
const dateFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: timezone,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const timeFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: timezone,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZoneName: "longOffset",
});
export const dayKey = (ms: number) => dateFormat.format(ms);
const localTime = (ms: number) =>
  timeFormat.format(ms).replace(" ", "T").replace(" GMT", "").replace("−", "-");
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const dayMs = 86_400_000;

function startOfDate(day: string) {
  if (!dayPattern.test(day))
    throw new Error("Usá una fecha con el formato AAAA-MM-DD");
  const midnight = Date.parse(day + "T00:00:00Z");
  if (
    !Number.isFinite(midnight) ||
    new Date(midnight).toISOString().slice(0, 10) !== day
  )
    throw new Error("Fecha de informe inválida");
  let low = midnight - dayMs;
  let high = midnight + dayMs;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (dayKey(middle) >= day) high = middle;
    else low = middle + 1;
  }
  if (dayKey(low) !== day) throw new Error("Fecha local inválida");
  return low;
}

export function periodFor(day: string) {
  const start = startOfDate(day);
  const next = new Date(Date.parse(day + "T00:00:00Z") + dayMs)
    .toISOString()
    .slice(0, 10);
  return { start, end: startOfDate(next) };
}

function markdown(text: string) {
  return text
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(
      /[^\p{L}\p{N}\p{M} .,’'¿?¡()]/gu,
      (char) => "&#" + char.codePointAt(0) + ";",
    )
    .replace(/^(\d+)\. /, "$1&#46; ");
}

const severityLabels: Record<Finding["severity"], string> = {
  none: "Sin alerta",
  low: "Baja",
  medium: "Media",
  high: "Alta",
};
const confidenceLabels: Record<Finding["confidence"], string> = {
  low: "baja",
  medium: "media",
  high: "alta",
};
const categoryLabels: Record<Finding["category"], string> = {
  normal: "Interacción habitual",
  bullying: "Posible acoso",
  threat: "Amenaza",
  self_harm: "Autolesión",
  coercion: "Coacción",
  other: "Otra categoría",
};
const gapLabels: Readonly<Record<string, string>> = {
  capture_not_started: "Captura aún sin iniciar",
  restart: "Reinicio de la captura",
  disconnect: "Desconexión",
  checkpoint_stale: "Sin confirmación reciente de la captura",
  non_live_batch_excluded: "Lote de mensajes excluido por origen incierto",
  bulk_delete_unresolved: "Eliminación masiva sin resolver",
};

export function generateReport(
  storage: Storage,
  root: string,
  day: string,
  now: number,
) {
  const { start, end } = periodFor(day);
  if (start > now)
    throw new Error("No se puede generar un informe para una fecha futura");
  privateDirectory(root);
  const daily = join(root, "daily");
  privateDirectory(daily);
  return storage.transaction(() => {
    const observedUntil = Math.min(now, end);
    const firstOnline = Number(storage.setting("first_online") ?? 0);
    const heartbeat = Number(storage.setting("heartbeat") ?? 0);
    const lastIngest = Number(storage.setting("last_ingested") ?? 0);
    const lastAnalysis = Number(storage.setting("last_analysis") ?? 0);
    const gaps = storage.gaps(start, observedUntil).map((gap) => ({
      start: localTime(Math.max(start, gap.start)),
      end:
        gap.end === null || gap.end > observedUntil ? null : localTime(gap.end),
      reason: gap.reason,
    }));
    if (firstOnline === 0 || firstOnline > start) {
      const boundary = Math.min(observedUntil, firstOnline || observedUntil);
      gaps.unshift({
        start: localTime(start),
        end: boundary === observedUntil ? null : localTime(boundary),
        reason: "capture_not_started",
      });
    }
    if (
      heartbeat >= start &&
      heartbeat < observedUntil - 90_000 &&
      storage.setting("capture") === "online" &&
      !gaps.some((gap) => gap.end === null)
    ) {
      gaps.push({
        start: localTime(heartbeat),
        end: null,
        reason: "checkpoint_stale",
      });
    }
    const activity = storage.activity(start, end);
    const findings = storage.findings(start, end);
    const pending = activity.reduce((total, chat) => total + chat.pending, 0);
    const retrying = activity.reduce((total, chat) => total + chat.retrying, 0);
    const metadata = {
      schemaVersion: 1,
      day,
      timezone,
      period: { start: localTime(start), end: localTime(end) },
      generatedAt: localTime(now),
      observedUntil: localTime(observedUntil),
    };
    const health = {
      gaps,
      pending,
      retrying,
      lastIngest: lastIngest ? localTime(lastIngest) : null,
      lastAnalysis: lastAnalysis ? localTime(lastAnalysis) : null,
      activity,
    };
    const lines = [
      "# Informe diario de WhatsApp — " + day,
      "",
      `- Período del ${metadata.period.start} al ${metadata.period.end} (${timezone})`,
      `- Informe generado el ${metadata.generatedAt}`,
      `- Cobertura evaluada hasta ${metadata.observedUntil}`,
      `- Chats con actividad: ${activity.length}`,
      `- Mensajes pendientes de análisis: ${pending} (${retrying} con al menos un intento fallido)`,
      "- Última recepción registrada: " + (health.lastIngest ?? "sin registro"),
      "- Último análisis completado: " +
        (health.lastAnalysis ?? "sin registro"),
      "",
      "## Cobertura de la captura y del análisis",
      "",
      ...(gaps.length
        ? gaps.map(
            ({ reason, start, end }) =>
              `- ${gapLabels[reason] ?? "Interrupción de la captura"} ${end ? `del ${start} al ${end}` : `desde ${start} hasta el final del período observado`}`,
          )
        : [
            "No se registraron interrupciones. Puede haber mensajes que la captura no haya recibido.",
          ]),
      "",
      "## Patrones de interacción",
      "",
      ...(activity.length
        ? activity.map((chat) => {
            const type =
              chat.chatType === "group" ? "Chat grupal" : "Chat directo";
            return `- ${type} \`${chat.chat}\` — mensajes enviados: ${chat.sent}, recibidos: ${chat.received}, participantes identificados: ${chat.participants}, mensajes de tipo no compatible: ${chat.unsupported}, eliminados: ${chat.deleted}.`;
          })
        : [
            gaps.length
              ? "No se capturó actividad. Revisá las interrupciones de la captura."
              : "No se capturó actividad durante el período observado.",
          ]),
      "",
      "## Observaciones del análisis",
      "",
      ...(findings.length
        ? findings.flatMap(({ chat, finding }) => {
            const source =
              finding.source === "local" ? "reglas locales" : "OpenAI";
            const severity = severityLabels[finding.severity];
            const category = categoryLabels[finding.category];
            const confidence = confidenceLabels[finding.confidence];
            return [
              `- **${severity}** / ${category} / confianza ${confidence} (${source}, chat \`${chat}\`)`,
              "  - " + markdown(finding.summary),
              "  - Seguimiento sugerido — " + markdown(finding.followUp),
              "  - Referencias de mensajes " +
                finding.messageIds.map((id) => "`" + id + "`").join(", "),
              ...finding.evidence.map(
                ({ messageId, excerpt }) =>
                  "  - Fragmento `" +
                  messageId +
                  "` — «" +
                  markdown(excerpt) +
                  "»",
              ),
            ];
          })
        : [
            "No se registraron observaciones. Revisá el análisis pendiente y la cobertura de la captura.",
          ]),
      "",
      "Las observaciones sirven para orientar una conversación en familia. La intención y las circunstancias pueden ser inciertas.",
      "",
    ];
    const records = [
      { ...metadata, type: "coverage", ...health },
      ...findings.map(({ id, chat, time, analyzedAt, finding }) => ({
        ...metadata,
        type: finding.severity === "none" ? "observation" : "alert",
        id,
        chat,
        messageTime: localTime(time),
        analyzedAt: localTime(analyzedAt),
        ...finding,
      })),
    ];
    atomicWrite(join(daily, day + ".md"), lines.join("\n"));
    atomicWrite(
      join(root, day + ".jsonl"),
      records.map((record) => JSON.stringify(record)).join("\n") + "\n",
    );
    storage.reportRun(day, now);
    return { day, records };
  });
}

export function refreshReports(
  storage: Storage,
  root: string,
  now: number,
  retentionDays: number,
) {
  storage.prune(now, retentionDays);
  const cutoff = now - retentionDays * dayMs;
  const daily = join(root, "daily");
  const published = new Set([dayKey(now)]);
  for (const [directory, extension] of [
    [root, ".jsonl"],
    [daily, ".md"],
  ] as const) {
    if (!existsSync(directory)) continue;
    for (const filename of readdirSync(directory)) {
      if (!filename.endsWith(extension)) continue;
      const day = filename.slice(0, -extension.length);
      if (!dayPattern.test(day)) continue;
      if (periodFor(day).end <= cutoff) {
        unlinkSync(join(directory, filename));
        storage.forgetReportRun(day);
      } else published.add(day);
    }
  }
  // Render dates with activity even if analysis finished after the local midnight.
  for (let offset = 1; offset <= retentionDays; offset++) {
    const day = dayKey(now - offset * dayMs);
    const period = periodFor(day);
    if (
      storage.activity(period.start, period.end).length ||
      storage.gaps(period.start, period.end).length
    )
      published.add(day);
  }
  for (const day of published) generateReport(storage, root, day, now);
}
