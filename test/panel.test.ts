import assert from "node:assert/strict";
import { once } from "node:events";
import {
  lstatSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createPanelPassword, readPanelConfig } from "../src/panel-config.ts";
import { PanelFiles } from "../src/panel-files.ts";
import { createPanel } from "../src/panel.ts";
import { dayKey } from "../src/reports.ts";

test("the private panel supports sign-in, reports, uploads and logout on /waagent", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "wa-panel-"));
  const files = new PanelFiles(root, 7, false);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const day = dayKey(Date.now());
  writeFileSync(
    join(root, "daily", day + ".md"),
    "# Informe sintético\n\n| Dato | Detalle |\n|---|---|\n| Grupo | **6.º B** |",
  );
  writeFileSync(join(root, day + ".jsonl"), '{"type":"coverage"}\n');
  const { password, stored } = await createPanelPassword();
  const settings = readPanelConfig({
    PANEL_USER: "pruebas",
    PANEL_PASSWORD_HASH: stored,
  });
  const server = createPanel(settings, files);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  settings.origin = new URL("http://127.0.0.1:" + address.port);
  const get = (path: string, cookie?: string) =>
    fetch(settings.origin.origin + path, {
      redirect: "manual",
      headers: cookie ? { cookie } : {},
    });
  const post = (
    path: string,
    body: string | Buffer,
    contentType: string,
    cookie?: string,
    origin = settings.origin.origin,
  ) =>
    fetch(settings.origin.origin + path, {
      method: "POST",
      redirect: "manual",
      headers: {
        origin,
        "content-type": contentType,
        ...(cookie ? { cookie } : {}),
      },
      body: typeof body === "string" ? body : new Uint8Array(body),
    });
  const loginForm = await get("/waagent");
  assert.equal(loginForm.headers.get("referrer-policy"), "same-origin");
  assert.match(await loginForm.text(), /Iniciar sesión/);
  assert.equal((await get("/waagent/descargar/" + day)).status, 401);
  assert.equal((await get("/waagent/datos/" + day)).status, 401);
  assert.equal(
    (
      await post(
        "/waagent/ingresar",
        "usuario=pruebas&clave=incorrecta",
        "application/x-www-form-urlencoded",
      )
    ).status,
    401,
  );
  const login = await post(
    "/waagent/ingresar",
    new URLSearchParams({ usuario: "pruebas", clave: password }).toString(),
    "application/x-www-form-urlencoded",
  );
  assert.equal(login.status, 303);
  const header = login.headers.get("set-cookie") ?? "";
  assert.match(header, /Path=\/waagent; HttpOnly; SameSite=Strict/);
  const cookie = header.split(";")[0];
  assert.ok(cookie);
  const page = await get("/waagent", cookie);
  assert.match(page.headers.get("cache-control") ?? "", /no-store/);
  const index = await page.text();
  assert.match(index, /<h1>Informes diarios<\/h1>/);
  assert.match(index, new RegExp("/waagent/informe/" + day));
  assert.doesNotMatch(index, /6.º B/);
  const article = await (await get("/waagent/informe/" + day, cookie)).text();
  assert.match(article, /<h1>Informe sintético<\/h1>/);
  assert.match(article, /<strong>6.º B<\/strong>/);
  assert.match(article, /Todos los informes/);
  assert.equal(
    (await get("/waagent/encabezado.jpg")).headers.get("content-type"),
    "image/jpeg",
  );
  assert.equal(
    await (await get("/waagent/datos/" + day, cookie)).text(),
    '{"type":"coverage"}\n',
  );
  assert.equal(
    (
      await post(
        "/waagent/subir?nombre=prueba.md",
        "abc",
        "text/markdown",
        cookie,
        "https://untrusted.invalid",
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await post(
        "/waagent/subir?nombre=prueba.md",
        Buffer.alloc(512 * 1024 + 1),
        "text/markdown",
        cookie,
      )
    ).status,
    413,
  );
  const upload = await post(
    "/waagent/subir?nombre=otro.md",
    "# Otro informe\n<script>alert(1)</script>",
    "text/markdown",
    cookie,
  );
  assert.equal(upload.status, 201);
  const item = (await upload.json()) as { path: string };
  const uploaded = await (await get(item.path, cookie)).text();
  assert.match(uploaded, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(uploaded, /<script>alert/);
  const key = item.path.split("/").at(-1);
  assert.ok(key);
  if (process.platform !== "win32")
    assert.equal(lstatSync(join(root, "uploads", key)).mode & 0o777, 0o600);
  if (process.platform !== "win32") {
    symlinkSync(
      join(root, day + ".jsonl"),
      join(root, "daily", dayKey(Date.now() - 86400000) + ".md"),
    );
    assert.equal(files.list(Date.now()).length, 2);
  }
  assert.equal(
    (
      await post(
        "/waagent/salir",
        "",
        "application/x-www-form-urlencoded",
        cookie,
      )
    ).status,
    303,
  );
  assert.equal((await get("/waagent/datos/" + day, cookie)).status, 401);
});

test("the public panel requires the CloudFront origin token and issues a secure cookie", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "wa-public-panel-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { password, stored } = await createPanelPassword();
  const token = "s".repeat(32);
  const origin = "https://marcos-lucas.uy";
  const config = readPanelConfig({
    PANEL_USER: "pruebas",
    PANEL_PASSWORD_HASH: stored,
    PANEL_PROXY_TOKEN: token,
    PANEL_ORIGIN: origin,
  });
  const server = createPanel(config, new PanelFiles(root, 7, false));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const send = (
    path: string,
    headers: Record<string, string>,
    payload?: string,
  ) =>
    new Promise<{ status: number | undefined; cookie: string | undefined }>(
      (resolve, reject) => {
        const req = httpRequest(
          {
            hostname: "127.0.0.1",
            port: address.port,
            path,
            method: payload ? "POST" : "GET",
            headers: { host: config.origin.host, ...headers },
          },
          (response) => {
            response.resume();
            resolve({
              status: response.statusCode,
              cookie: response.headers["set-cookie"]?.[0],
            });
          },
        );
        req.on("error", reject);
        req.end(payload);
      },
    );
  assert.equal((await send("/waagent", {})).status, 404);
  const login = await send(
    "/waagent/ingresar",
    {
      "x-waagent-origin": token,
      origin,
      "content-type": "application/x-www-form-urlencoded",
    },
    new URLSearchParams({ usuario: "pruebas", clave: password }).toString(),
  );
  assert.equal(login.status, 303);
  assert.match(login.cookie ?? "", /^__Secure-waagent_session=.*; Secure$/);
});
