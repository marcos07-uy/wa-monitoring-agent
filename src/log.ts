export const logEvents = [
  "analysis_retry",
  "analysis_api_error",
  "analysis_usage",
  "command_failed",
  "panel_failure",
  "notification_retry",
  "notification_delivered",
] as const;

export type LogEvent = (typeof logEvents)[number];
const eventMessages: Record<LogEvent, string> = {
  analysis_retry: "El análisis falló. Se volverá a intentar.",
  analysis_api_error: "Falló la solicitud a la API de OpenAI.",
  analysis_usage: "Consumo de la API de OpenAI.",
  panel_failure: "Falló una operación del panel.",
  notification_retry: "Falló el aviso externo. Se volverá a intentar.",
  notification_delivered: "Aviso de gravedad alta entregado.",
  command_failed: "No se pudo completar el comando.",
};
const numericFields = [
  "inputTokens",
  "cachedInputTokens",
  "outputTokens",
  "estimatedUsd",
  "status",
  "count",
] as const;

export function formatLog(
  event: LogEvent,
  fields: Record<string, unknown> = {},
) {
  const safe: Record<string, number> = {};
  for (const key of numericFields) {
    const value = fields[key];
    if (typeof value === "number" && Number.isFinite(value)) safe[key] = value;
  }
  return JSON.stringify({
    time: new Date().toISOString(),
    event,
    message: eventMessages[event],
    ...safe,
  });
}

export function log(event: LogEvent, fields?: Record<string, unknown>) {
  process.stderr.write(formatLog(event, fields) + "\n");
}
