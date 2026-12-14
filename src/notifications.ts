import { log } from "./log.ts";
import { panelPath } from "./panel-config.ts";
import { dayKey, generateReport } from "./reports.ts";
import type { Storage } from "./storage.ts";

export function readNotificationConfig(env: NodeJS.ProcessEnv) {
  if (!env.ALERT_WEBHOOK_URL) return;
  const endpoint = new URL(env.ALERT_WEBHOOK_URL);
  const panel = new URL(env.PANEL_ORIGIN ?? "");
  if (
    endpoint.protocol !== "https:" ||
    endpoint.username ||
    endpoint.password ||
    endpoint.hash ||
    panel.protocol !== "https:" ||
    panel.href !== panel.origin + "/" ||
    !env.ALERT_WEBHOOK_TOKEN ||
    !/^[a-zA-Z0-9_-]{32,128}$/.test(env.ALERT_WEBHOOK_TOKEN)
  ) {
    throw new Error(
      "El webhook requiere HTTPS, un token válido y PANEL_ORIGIN con HTTPS.",
    );
  }
  return { endpoint, panel, token: env.ALERT_WEBHOOK_TOKEN };
}

export type NotificationConfig = NonNullable<
  ReturnType<typeof readNotificationConfig>
>;

export async function deliverNotification(
  storage: Storage,
  reports: string,
  config: NotificationConfig,
  signal?: AbortSignal,
  fetcher = fetch,
  clock = Date.now,
) {
  if (signal?.aborted) return false;
  const job = storage.claimNotification(clock());
  if (!job) return false;
  const day = dayKey(job.time);
  let delivered = false;
  try {
    generateReport(storage, reports, day, clock());
    const timeout = AbortSignal.timeout(8000);
    const response = await fetcher(config.endpoint, {
      method: "POST",
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + config.token,
        "idempotency-key": job.id,
      },
      body: JSON.stringify({
        id: job.id,
        event: "high_severity_alert",
        severity: "high",
        message:
          "Hay una alerta de gravedad alta para revisar en el panel privado.",
        url: new URL(panelPath + "/informe/" + day, config.panel).href,
      }),
    });
    await response.body?.cancel().catch(() => undefined);
    delivered = response.ok;
    log(delivered ? "notification_delivered" : "notification_retry", {
      status: response.status,
    });
  } catch {
    if (!signal?.aborted) log("notification_retry");
  }
  storage.finishNotification(job, clock(), delivered);
  return true;
}
