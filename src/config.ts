import { z } from "zod";

const number = (fallback: number, min: number, max: number) =>
  z.preprocess(
    (value) => (value === "" || value === undefined ? fallback : value),
    z.coerce.number().int().min(min).max(max),
  );
const optional = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().trim().min(1).optional(),
);
const price = z.preprocess(
  (value) => (value === "" || value === undefined ? undefined : value),
  z.coerce.number().finite().nonnegative().optional(),
);
const schema = z.object({
  ANALYZER: z.preprocess(
    (value) => (value === "" || value === undefined ? "local" : value),
    z.enum(["local", "openai"]),
  ),
  OPENAI_API_KEY: optional,
  OPENAI_MODEL: optional,
  OPENAI_ZDR_CONFIRMED: z.preprocess(
    (value) => (value === "" || value === undefined ? "false" : value),
    z.enum(["true", "false"]),
  ),
  RETENTION_DAYS: number(7, 1, 90),
  BATCH_SIZE: number(12, 1, 50),
  CONTEXT_SIZE: number(8, 0, 25),
  MAX_INPUT_CHARS: number(12000, 2000, 50000),
  MAX_OUTPUT_TOKENS: number(1800, 256, 8000),
  OPENAI_INPUT_USD_PER_MTOK: price,
  OPENAI_OUTPUT_USD_PER_MTOK: price,
});

export function readConfig(env: NodeJS.ProcessEnv) {
  const config = schema.safeParse(env);
  if (!config.success)
    throw new Error(
      "Configuración inválida en " +
        config.error.issues.map((issue) => issue.path.join(".")).join(", "),
    );
  const result = config.data;
  if (result.ANALYZER === "openai") {
    if (
      !result.OPENAI_API_KEY ||
      !/^sk-[a-zA-Z0-9_-]{20,}$/.test(result.OPENAI_API_KEY) ||
      !result.OPENAI_MODEL ||
      result.OPENAI_ZDR_CONFIRMED !== "true"
    ) {
      throw new Error(
        "Para usar OpenAI, configurá una clave con formato válido, elegí un modelo y confirmá que el proyecto tenga activada la retención cero de datos (ZDR).",
      );
    }
  }
  return result;
}

export type Config = ReturnType<typeof readConfig>;
