import { randomUUID } from "node:crypto";
import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { atomicWrite, privateDirectory } from "./files.ts";
import { periodFor } from "./reports.ts";

export const uploadLimit = 512 * 1024;
const generatedLimit = 8 * 1024 * 1024;
const dayMs = 86_400_000;
const dated = /^\d{4}-\d\d-\d\d$/;
const uploaded = /^[a-f0-9-]{36}--[a-zA-Z0-9_-]{1,64}\.md$/;
const demoExample = "ejemplo-alerta-con-nombres";
const decoder = new TextDecoder("utf-8", { fatal: true });
export type PanelReport = {
  key: string;
  title: string;
  date: number;
  kind: "daily" | "upload";
};
function fileInfo(path: string) {
  try {
    const entry = lstatSync(path);
    return entry.isFile() ? entry : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function readText(path: string, limit: number) {
  if (!fileInfo(path)) return;
  let fd;
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if (
      ["ENOENT", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")
    )
      return;
    throw error;
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > limit) return;
    const data = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < data.length) {
      const read = readSync(fd, data, offset, data.length - offset, null);
      if (read === 0) return;
      offset += read;
    }
    return decoder.decode(data);
  } finally {
    closeSync(fd);
  }
}

export class PanelFiles {
  readonly #directory: string;
  readonly #daily: string;
  readonly #uploads: string;
  readonly #retentionMs: number;
  readonly #demo: boolean;

  constructor(directory: string, retentionDays: number, demo: boolean) {
    this.#directory = directory;
    this.#daily = join(directory, "daily");
    this.#uploads = join(directory, "uploads");
    this.#retentionMs = retentionDays * dayMs;
    this.#demo = demo;
    privateDirectory(directory);
    privateDirectory(this.#daily);
    privateDirectory(this.#uploads);
  }
  #day(key: string, now: number) {
    if (!dated.test(key)) return;
    try {
      const { start, end } = periodFor(key);
      if (start <= now && end > now - this.#retentionMs) return start;
    } catch {
      return;
    }
  }
  list(now: number): PanelReport[] {
    const reports: PanelReport[] = [];
    for (const name of readdirSync(this.#daily)) {
      if (!name.endsWith(".md")) continue;
      const key = name.slice(0, -3);
      const date = this.#day(key, now);
      const info = fileInfo(join(this.#daily, name));
      if (!info) continue;
      if (date !== undefined)
        reports.push({ key, title: "Informe del " + key, date, kind: "daily" });
      if (this.#demo && key === demoExample)
        reports.push({
          key,
          title: "Ejemplo con nombres",
          date: info.mtimeMs,
          kind: "daily",
        });
    }
    for (const key of readdirSync(this.#uploads)) {
      if (!uploaded.test(key)) continue;
      const info = fileInfo(join(this.#uploads, key));
      if (info && info.mtimeMs > now - this.#retentionMs)
        reports.push({
          key,
          title: key.slice(38, -3).replaceAll(/[-_]+/g, " "),
          date: info.mtimeMs,
          kind: "upload",
        });
    }
    return reports.sort((a, b) => b.date - a.date);
  }
  read(key: string, now: number) {
    if (uploaded.test(key)) {
      const path = join(this.#uploads, key);
      const info = fileInfo(path);
      return info && info.mtimeMs > now - this.#retentionMs
        ? readText(path, uploadLimit)
        : undefined;
    }
    if (
      this.#day(key, now) !== undefined ||
      (this.#demo && key === demoExample)
    )
      return readText(join(this.#daily, key + ".md"), generatedLimit);
  }
  jsonl(key: string, now: number) {
    if (this.#day(key, now) !== undefined)
      return readText(join(this.#directory, key + ".jsonl"), generatedLimit);
  }
  upload(filename: string, data: Buffer, now: number) {
    if (data.length > uploadLimit || !/\.md$/i.test(filename)) return;
    const name = filename
      .slice(0, -3)
      .normalize("NFKD")
      .replace(/[^a-zA-Z0-9_-]+/g, "-")
      .slice(0, 64)
      .replace(/^[-_]+|[-_]+$/g, "");
    let text;
    try {
      text = decoder.decode(data);
    } catch {
      return;
    }
    if (!text.trim() || text.includes("\0")) return;
    this.prune(now);
    if (
      readdirSync(this.#uploads).filter((key) => uploaded.test(key)).length >=
      100
    )
      return;
    const key = randomUUID() + "--" + (name || "informe") + ".md";
    atomicWrite(join(this.#uploads, key), text);
    return key;
  }
  prune(now: number) {
    for (const name of readdirSync(this.#uploads)) {
      if (!uploaded.test(name)) continue;
      const path = join(this.#uploads, name);
      const info = fileInfo(path);
      if (info && info.mtimeMs <= now - this.#retentionMs) {
        try {
          unlinkSync(path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
    }
  }
}
