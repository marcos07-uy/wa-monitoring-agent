import {
  chmodSync,
  lstatSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { randomUUID } from "node:crypto";

export function privateDirectory(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (!lstatSync(path).isDirectory())
    throw new Error("Expected a private directory");
  if (process.platform !== "win32") chmodSync(path, 0o700);
}

export function privateFile(path: string) {
  if (!lstatSync(path).isFile())
    throw new Error("Expected a regular local file");
  if (process.platform !== "win32") chmodSync(path, 0o600);
}

export function atomicWrite(path: string, contents: string) {
  const temporary = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporary, contents, {
      mode: 0o600,
      flag: "wx",
      flush: true,
    });
    renameSync(temporary, path);
  } finally {
    try {
      unlinkSync(temporary);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}
