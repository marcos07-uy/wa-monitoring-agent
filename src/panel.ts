import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import {
  equalSecret,
  panelPath as base,
  verifyPassword,
  type PanelConfig,
} from "./panel-config.ts";
import { PanelFiles, uploadLimit } from "./panel-files.ts";
import { loginPage, panelJs, reportIndex, reportPage } from "./panel-ui.ts";
import { log } from "./log.ts";

const sessionSeconds = 8 * 60 * 60;

async function body(request: IncomingMessage, limit: number) {
  const length = Number(request.headers["content-length"] ?? 0);
  if (length > limit) {
    request.resume();
    return;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({
    destroyOnReturn: false,
  }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) {
      request.resume();
      return;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

const html = "text/html; charset=utf-8";
const plain = "text/plain; charset=utf-8";

export function createPanel(config: PanelConfig, files: PanelFiles) {
  const assets = new URL(
    import.meta.url.endsWith(".ts") ? "../assets/" : "../../assets/",
    import.meta.url,
  );
  const css = readFileSync(new URL("panel.css", assets));
  const headerImage = readFileSync(new URL("encabezado.jpg", assets));
  const sessions = new Map<string, number>();
  const secure = config.origin.protocol === "https:";
  const cookieName = secure ? "__Secure-waagent_session" : "waagent_session";
  const cookie = (id: string, age: number) =>
    `${cookieName}=${id}; Path=${base}; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? "; Secure" : ""}`;
  let attempts = 0;
  let pending = 0;
  let attemptWindow = 0;

  async function handle(request: IncomingMessage, response: ServerResponse) {
    response.setHeaders(
      new Headers({
        "cache-control": "private, no-store, max-age=0",
        "content-security-policy":
          "default-src 'none'; style-src 'self'; img-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
        "referrer-policy": "same-origin",
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
        "x-robots-tag": "noindex, nofollow",
      }),
    );
    const reply = (status: number, content: string | Buffer, type = plain) => {
      response.writeHead(status, { "content-type": type }).end(content);
    };
    const redirect = (path: string) =>
      response.writeHead(303, { location: path }).end();
    if (
      request.headers.host !== config.origin.host ||
      (secure &&
        !equalSecret(
          String(request.headers["x-waagent-origin"] ?? ""),
          config.proxyToken ?? "",
        ))
    ) {
      return reply(404, "Página no encontrada.");
    }
    const url = new URL(request.url ?? "/", config.origin);
    const path = url.pathname;
    if (
      url.origin !== config.origin.origin ||
      (path !== base && !path.startsWith(base + "/"))
    ) {
      return reply(404, "Página no encontrada.");
    }
    if (
      request.method === "POST" &&
      request.headers.origin !== config.origin.origin
    ) {
      return reply(403, "Origen de la solicitud inválido.");
    }
    const get = request.method === "GET";
    const post = request.method === "POST";
    if (get && path === base + "/estilos.css")
      return reply(200, css, "text/css; charset=utf-8");
    if (get && path === base + "/encabezado.jpg")
      return reply(200, headerImage, "image/jpeg");

    const now = Date.now();
    const id =
      request.headers.cookie
        ?.split(";")
        .map((value) => value.trim())
        .find((value) => value.startsWith(cookieName + "="))
        ?.slice(cookieName.length + 1) ?? "";
    const active = (sessions.get(id) ?? 0) > now;
    if (!active) sessions.delete(id);
    if (post && path === base + "/ingresar") {
      if (
        !request.headers["content-type"]?.startsWith(
          "application/x-www-form-urlencoded",
        )
      )
        return reply(415, "Formato de inicio de sesión inválido.");
      if (now >= attemptWindow + 60_000) {
        attempts = 0;
        attemptWindow = now;
      }
      if (attempts >= 8 || pending >= 2)
        return reply(
          429,
          loginPage("Esperá un minuto antes de intentar de nuevo."),
          html,
        );
      attempts++;
      pending++;
      try {
        const bytes = await body(request, 2048);
        if (!bytes)
          return reply(
            413,
            loginPage("La solicitud supera el tamaño permitido."),
            html,
          );
        const form = new URLSearchParams(bytes.toString("utf8"));
        const username = form.get("usuario") ?? "";
        const password = form.get("clave") ?? "";
        const validPassword = await verifyPassword(
          password.slice(0, 128),
          config.password,
        );
        if (
          password.length > 128 ||
          !validPassword ||
          !equalSecret(username, config.user)
        ) {
          return reply(
            401,
            loginPage("Usuario o contraseña incorrectos."),
            html,
          );
        }
        sessions.delete(id);
        for (const [key, expires] of sessions)
          if (expires <= now) sessions.delete(key);
        if (sessions.size >= 16) {
          const oldest = sessions.keys().next().value;
          if (oldest) sessions.delete(oldest);
        }
        const token = randomBytes(32).toString("base64url");
        sessions.set(token, now + sessionSeconds * 1000);
        response.setHeader("set-cookie", cookie(token, sessionSeconds));
        return redirect(base);
      } finally {
        pending--;
      }
    }
    if (!active) {
      if (get && (path === base || path === base + "/"))
        return reply(200, loginPage(), html);
      if (get && path.startsWith(base + "/informe/")) return redirect(base);
      return reply(401, "Iniciá sesión para continuar.");
    }
    if (post && path === base + "/salir") {
      sessions.delete(id);
      response.setHeader("set-cookie", cookie("", 0));
      return redirect(base);
    }
    if (post && path === base + "/subir") {
      if (request.headers["content-type"] !== "text/markdown")
        return reply(415, "Subí un archivo Markdown.");
      const bytes = await body(request, uploadLimit);
      if (!bytes) return reply(413, "El archivo supera los 512 KB.");
      const key = files.upload(
        url.searchParams.get("nombre") ?? "",
        bytes,
        now,
      );
      if (!key) return reply(400, "El archivo no se pudo guardar.");
      return reply(
        201,
        JSON.stringify({ path: base + "/informe/" + encodeURIComponent(key) }),
        "application/json; charset=utf-8",
      );
    }
    if (!get) return reply(404, "Página no encontrada.");
    if (path === base + "/panel.js")
      return reply(200, panelJs, "text/javascript; charset=utf-8");

    const route =
      /^\/waagent\/(informe|descargar|datos)\/([a-zA-Z0-9_.-]+)$/.exec(path);
    if (route?.[1] === "datos" && route[2]) {
      const data = files.jsonl(route[2], now);
      if (data === undefined) return reply(404, "Informe no encontrado.");
      response.setHeader(
        "content-disposition",
        `attachment; filename="${route[2]}.jsonl"`,
      );
      return reply(200, data, "application/x-ndjson; charset=utf-8");
    }
    if (route?.[1] === "descargar" && route[2]) {
      const text = files.read(route[2], now);
      if (text === undefined) return reply(404, "Informe no encontrado.");
      const name = route[2].endsWith(".md") ? route[2] : route[2] + ".md";
      response.setHeader(
        "content-disposition",
        `attachment; filename="${name}"`,
      );
      return reply(200, text);
    }
    if (path !== base && path !== base + "/" && route?.[1] !== "informe")
      return reply(404, "Página no encontrada.");
    const reports = files.list(now);
    if (!route) return reply(200, reportIndex(reports), html);
    const report = reports.find((item) => item.key === route[2]);
    const text = report && files.read(report.key, now);
    if (!report || text === undefined)
      return reply(404, "Informe no encontrado.");
    return reply(
      200,
      reportPage(report, text, files.jsonl(report.key, now) !== undefined),
      html,
    );
  }

  const server = createServer(
    { requestTimeout: 20_000, headersTimeout: 10_000, maxHeaderSize: 8192 },
    (request, response) => {
      void handle(request, response).catch(() => {
        log("panel_failure");
        if (!response.headersSent)
          response.writeHead(500, { "content-type": plain });
        response.end("No se pudo completar la solicitud.");
      });
    },
  );
  server.maxConnections = 32;
  return server;
}

export async function runPanel(config: PanelConfig, files: PanelFiles) {
  files.prune(Date.now());
  const server = createPanel(config, files);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  process.stdout.write(`Panel disponible en ${config.origin.origin}${base}\n`);
  const pruning = setInterval(() => {
    try {
      files.prune(Date.now());
    } catch {
      log("panel_failure");
    }
  }, 60_000);
  const stop = () => server.close();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  await new Promise<void>((resolve, reject) => {
    server.once("close", resolve);
    server.once("error", reject);
  }).finally(() => {
    clearInterval(pruning);
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  });
}
