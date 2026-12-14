import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BaileysEvents } from "./baileys-events.ts";
import { readConfig } from "./config.ts";
import { demo } from "./demo.ts";
import { privateDirectory } from "./files.ts";
import { log } from "./log.ts";
import {
  deliverNotification,
  readNotificationConfig,
} from "./notifications.ts";
import { createPanelPassword, readPanelConfig } from "./panel-config.ts";
import { PanelFiles } from "./panel-files.ts";
import { runPanel } from "./panel.ts";
import { openAIAnalyzer } from "./openai-analyzer.ts";
import {
  dayKey,
  generateReport,
  periodFor,
  refreshReports,
} from "./reports.ts";
import { Storage } from "./storage.ts";
import { processBatch } from "./worker.ts";

const commands = [
  "demo",
  "run",
  "analyze",
  "report",
  "prune",
  "link",
  "help",
  "panel",
  "panel-clave",
];

async function main([command = "help", date, ...rest]: string[]) {
  if (
    !commands.includes(command) ||
    rest.length ||
    (date && command !== "report")
  ) {
    process.stderr.write(
      "Uso: npm start -- <demo|run|analyze|report [AAAA-MM-DD]|prune|link|panel|panel-clave|help>\n",
    );
    process.exitCode = 2;
    return;
  }
  if (command === "help") {
    process.stdout.write(
      "Comandos: demo, run, analyze, report [AAAA-MM-DD], prune, link, panel, panel-clave\n",
    );
    return;
  }
  if (command === "link") {
    process.stderr.write(
      "La vinculación está bloqueada porque Baileys 7.2.1 envía actualizaciones de presencia y confirmaciones de entrega de forma automática. Usá el comando demo para probar los informes locales.\n",
    );
    process.exitCode = 2;
    return;
  }
  if (command === "panel-clave") {
    const { password, stored } = await createPanelPassword();
    process.stdout.write(
      `Contraseña del panel: ${password}\nPANEL_PASSWORD_HASH=${stored}\n`,
    );
    return;
  }
  let config;
  let panel;
  let notifications;
  try {
    if (command !== "demo") {
      try {
        process.loadEnvFile(".env");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw new Error("No se pudo cargar el archivo .env.");
        }
      }
    }
    const environment =
      command === "demo"
        ? {}
        : command === "panel"
          ? { RETENTION_DAYS: process.env.RETENTION_DAYS }
          : process.env;
    config = readConfig(environment);
    if (date) periodFor(date);
    if (command === "panel") panel = readPanelConfig(process.env);
    if (command === "run") notifications = readNotificationConfig(process.env);
  } catch (error) {
    process.stderr.write(
      (error instanceof Error ? error.message : "Configuración inválida") +
        "\n",
    );
    process.exitCode = 2;
    return;
  }
  process.umask(0o077);
  privateDirectory("data");
  const base =
    command === "demo" || panel?.demo ? join("data", "demo") : "data";
  privateDirectory(base);
  const root = join(base, "reports");
  if (panel) {
    await runPanel(
      panel,
      new PanelFiles(root, config.RETENTION_DAYS, panel.demo),
    );
    return;
  }
  const storage = new Storage(join(base, "monitor.sqlite"));
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const now = Date.now();
    if (
      date &&
      (periodFor(date).start > now ||
        periodFor(date).end <= now - config.RETENTION_DAYS * 86_400_000)
    ) {
      process.stderr.write(
        "Elegí una fecha dentro del período de conservación.\n",
      );
      process.exitCode = 2;
      return;
    }
    if (command === "demo") {
      storage.prune(now, config.RETENTION_DAYS);
      demo(new BaileysEvents(storage, config.RETENTION_DAYS), now);
    }
    const analyzer =
      (command === "run" || command === "analyze") &&
      config.ANALYZER === "openai"
        ? openAIAnalyzer(config)
        : undefined;
    if (command === "report") {
      storage.prune(now, config.RETENTION_DAYS);
      generateReport(storage, root, date ?? dayKey(now), now);
    } else {
      let nextReport = 0;
      do {
        if (Date.now() >= nextReport) {
          refreshReports(storage, root, Date.now(), config.RETENTION_DAYS);
          nextReport = Date.now() + 60_000;
        }
        if (command === "prune") break;
        const status = await processBatch(
          storage,
          config,
          analyzer,
          controller.signal,
        );
        const notified =
          notifications &&
          (await deliverNotification(
            storage,
            root,
            notifications,
            controller.signal,
          ));
        if (status === "idle" && !notified) {
          if (command !== "run" || controller.signal.aborted) break;
          await delay(5000, undefined, { signal: controller.signal });
        }
      } while (!controller.signal.aborted);
      if (command !== "prune")
        refreshReports(storage, root, Date.now(), config.RETENTION_DAYS);
    }
    if (command !== "run")
      process.stdout.write("Carpeta de informes: " + root + "\n");
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    storage.close();
  }
}

await main(process.argv.slice(2)).catch(() => {
  log("command_failed");
  process.exitCode = 1;
});
