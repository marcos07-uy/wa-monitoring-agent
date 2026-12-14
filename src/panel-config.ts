import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { z } from "zod";

export const panelPath = "/waagent";
const derive = (password: string, salt: string) =>
  new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, (error, result) => {
      if (error) reject(error);
      else resolve(result);
    });
  });

export async function createPanelPassword() {
  const password = randomBytes(24).toString("base64url");
  const salt = randomBytes(16).toString("hex");
  const hash = (await derive(password, salt)).toString("hex");
  return { password, stored: salt + ":" + hash };
}

export function equalSecret(a: string, b: string) {
  return timingSafeEqual(
    createHash("sha256").update(a).digest(),
    createHash("sha256").update(b).digest(),
  );
}

export async function verifyPassword(password: string, stored: string) {
  const [salt = "", hash = ""] = stored.split(":");
  return timingSafeEqual(
    await derive(password, salt),
    Buffer.from(hash, "hex"),
  );
}

export function readPanelConfig(env: NodeJS.ProcessEnv) {
  const result = z
    .object({
      PANEL_USER: z.string().min(1).max(80),
      PANEL_PASSWORD_HASH: z.string().regex(/^[0-9a-f]{32}:[0-9a-f]{128}$/),
      PANEL_ORIGIN: z.string().optional(),
      PANEL_PORT: z.coerce.number().int().min(1).max(65535),
      PANEL_PROXY_TOKEN: z
        .string()
        .regex(/^[a-zA-Z0-9_-]{32,128}$/)
        .optional(),
      PANEL_DEMO: z.enum(["true", "false"]).optional(),
    })
    .safeParse({
      ...Object.fromEntries(
        Object.entries(env).filter(([, value]) => value !== ""),
      ),
      PANEL_PORT: env.PANEL_PORT || "3080",
    });
  if (!result.success)
    throw new Error(
      "Configuración del panel inválida en " +
        result.error.issues.map((issue) => issue.path.join(".")).join(", "),
    );
  const settings = result.data;
  const local = "http://127.0.0.1:" + settings.PANEL_PORT;
  const origin = new URL(settings.PANEL_ORIGIN ?? local);
  if (
    origin.href !== origin.origin + "/" ||
    (origin.origin !== local &&
      (origin.protocol !== "https:" || !settings.PANEL_PROXY_TOKEN))
  ) {
    throw new Error(
      "El panel público requiere PANEL_ORIGIN con HTTPS y PANEL_PROXY_TOKEN.",
    );
  }
  if (origin.origin !== local && settings.PANEL_DEMO === "true") {
    throw new Error("PANEL_DEMO solo está disponible en localhost.");
  }
  return {
    user: settings.PANEL_USER,
    password: settings.PANEL_PASSWORD_HASH,
    origin,
    port: settings.PANEL_PORT,
    proxyToken: settings.PANEL_PROXY_TOKEN,
    demo: settings.PANEL_DEMO === "true",
  };
}
export type PanelConfig = ReturnType<typeof readPanelConfig>;
