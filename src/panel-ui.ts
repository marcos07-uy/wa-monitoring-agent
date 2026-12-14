import { panelPath as base } from "./panel-config.ts";
import type { PanelReport } from "./panel-files.ts";

const date = new Intl.DateTimeFormat("es-UY", {
  timeZone: "America/Montevideo",
  dateStyle: "long",
});

const escapes: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
export function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, (char) => escapes[char] ?? "");
}

function inline(line: string) {
  const plain = (text: string) =>
    escapeHtml(
      text.replace(/&#([0-9]{1,7});/g, (entity: string, number: string) => {
        const code = Number(number);
        return code > 31 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : entity;
      }),
    );
  return line
    .split(/(`[^`]+`|\*\*[^*]+\*\*)/g)
    .map((part, index) => {
      if (index % 2 === 0) return plain(part);
      if (part.startsWith("`"))
        return "<code>" + plain(part.slice(1, -1)) + "</code>";
      return "<strong>" + plain(part.slice(2, -2)) + "</strong>";
    })
    .join("");
}

export function renderMarkdown(text: string) {
  const content: string[] = [];
  let block: "ul" | "table" | undefined;
  const close = () => {
    if (block) content.push("</" + block + ">");
    block = undefined;
  };
  for (const raw of text.split(/\r?\n/)) {
    const row = raw.trim();
    const heading = /^(#{1,6})\s+(.+)$/.exec(row);
    if (row.startsWith("|") && row.endsWith("|")) {
      const cells = row
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim());
      if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
      const first = block !== "table";
      if (first) {
        close();
        block = "table";
        content.push("<table>");
      }
      const tag = first ? "th" : "td";
      content.push(
        "<tr>" +
          cells
            .map((cell) => "<" + tag + ">" + inline(cell) + "</" + tag + ">")
            .join("") +
          "</tr>",
      );
    } else if (/^[-*]\s/.test(row)) {
      if (block !== "ul") {
        close();
        block = "ul";
        content.push("<ul>");
      }
      content.push("<li>" + inline(row.slice(2)) + "</li>");
    } else {
      close();
      if (heading?.[1] && heading[2]) {
        const level = Math.max(2, heading[1].length);
        content.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      } else if (row) content.push("<p>" + inline(row) + "</p>");
    }
  }
  close();
  return content.join("\n");
}

function shell(
  title: string,
  navigation: string,
  heading: string,
  body: string,
) {
  return `<!doctype html><html lang="es-UY"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} · Informes de WhatsApp</title>
  <link rel="stylesheet" href="${base}/estilos.css">
  </head><body>
  <header class="intro">
    <nav aria-label="Navegación principal">
      <a class="site-name" href="/" rel="noreferrer">Marcos Lucas</a>
      ${navigation}
    </nav>
    <div class="headline"><h1>${heading}</h1></div>
  </header>
  ${body}
  </body></html>`;
}

export function loginPage(error = "") {
  return shell(
    "Iniciar sesión",
    "",
    "Informes de WhatsApp",
    `<main class="column login">
  <h2>Iniciar sesión</h2>
  ${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ""}
  <form method="post" action="${base}/ingresar">
    <label>Usuario<input name="usuario" autocomplete="username" maxlength="80" required autofocus></label>
    <label>Contraseña<input name="clave" type="password" autocomplete="current-password" maxlength="128" required></label>
    <button type="submit">Ingresar</button>
  </form></main>`,
  );
}

const panelNav = `<div class="nav-links">
  <a href="${base}">Informes diarios</a>
  <form method="post" action="${base}/salir"><button type="submit">Cerrar sesión</button></form>
</div>`;

export function reportIndex(reports: PanelReport[]) {
  const entries = reports
    .map((item) => {
      const dated =
        item.kind === "daily" && /^\d{4}-\d{2}-\d{2}$/.test(item.key);
      const title = dated ? date.format(item.date) : item.title;
      const metadata = [
        item.kind === "upload" ? "Cargado manualmente" : "Ejemplo",
        date.format(item.date),
      ].join(" · ");
      const label = escapeHtml(title);
      return `<li><a href="${base}/informe/${encodeURIComponent(item.key)}">
      <h2>${dated ? `<time datetime="${item.key}">${label}</time>` : label}</h2>
      ${dated ? "" : `<p class="post-meta">${metadata}</p>`}
    </a></li>`;
    })
    .join("");
  return shell(
    "Informes diarios",
    panelNav,
    "Informes diarios",
    `<main class="column archive">
      ${entries ? `<ol class="report-list">${entries}</ol>` : "<p>Todavía no hay informes.</p>"}
      <details class="upload">
        <summary>Subir un informe</summary>
        <form id="carga" action="${base}/subir">
          <input class="file-input" type="file" id="archivo" accept=".md,text/markdown" aria-describedby="nombre-archivo" required>
          <label class="file-picker" for="archivo">Elegir archivo Markdown</label>
          <p class="file-name" id="nombre-archivo" aria-live="polite">Ningún archivo elegido</p>
          <button type="submit">Subir informe</button>
          <p id="estado" aria-live="polite"></p>
        </form>
      </details>
    </main><script src="${base}/panel.js" defer></script>`,
  );
}

export function reportPage(report: PanelReport, text: string, jsonl: boolean) {
  const trimmed = text.trimStart();
  const heading = /^# ([^\r\n]+)(?:\r?\n|$)/.exec(trimmed);
  const title = heading?.[1] ?? report.title;
  const body = heading ? trimmed.slice(heading[0].length) : text;
  const key = encodeURIComponent(report.key);
  return shell(
    title,
    panelNav,
    inline(title),
    `<main class="column">
      <p class="back"><a href="${base}">← Todos los informes</a></p>
      <article>${renderMarkdown(body)}</article>
      <nav class="downloads" aria-label="Descargas">
        <a href="${base}/descargar/${key}">Descargar Markdown</a>
        ${jsonl ? `<a href="${base}/datos/${key}">Descargar JSONL</a>` : ""}
      </nav>
    </main>`,
  );
}

export const panelJs = `
const form = document.getElementById("carga");
const input = document.getElementById("archivo");
const status = document.getElementById("estado");
const filename = document.getElementById("nombre-archivo");
input.addEventListener("change", () => {
  filename.textContent = input.files[0]?.name ?? "Ningún archivo elegido";
});
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const file = input.files[0];
  if (!file || !file.name.toLowerCase().endsWith(".md") || file.size > ${512 * 1024}) {
    status.textContent = "Elegí un archivo Markdown de hasta 512 KB.";
    return;
  }
  const button = form.querySelector("button");
  button.disabled = true;
  status.textContent = "Subiendo informe…";
  try {
    const url = new URL(form.action);
    url.searchParams.set("nombre", file.name);
    const response = await fetch(url, {method:"POST", headers:{"Content-Type":"text/markdown"},body:file});
    if (response.status === 401) { location.assign("${base}"); return; }
    if (!response.ok) throw new Error();
    const result = await response.json();
    location.assign(result.path);
  } catch {
    status.textContent = "No se pudo subir el archivo. Revisá el formato y el espacio disponible.";
    button.disabled = false;
  }
});
`;
