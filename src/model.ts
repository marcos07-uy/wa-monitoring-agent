import { redactText } from "./privacy.ts";
import { z } from "zod";

export type Incoming = {
  chat: string;
  chatAlt?: string;
  participant: string;
  participantAlt?: string;
  transportId: string;
  group: boolean;
  sent: boolean;
  time: number;
  versionTime: number;
  kind: string;
  text: string;
  operation: "create" | "edit" | "delete";
};

export type Message = {
  id: string;
  chat: string;
  participant: string;
  group_chat: number;
  sent: number;
  time: number;
  seen: number;
  kind: string;
  text: string;
  revision: number;
  attempts: number;
  analyzed_at: number | null;
};

const observationShape = {
  severity: z.enum(["none", "low", "medium", "high"]),
  category: z.enum([
    "normal",
    "bullying",
    "threat",
    "self_harm",
    "coercion",
    "other",
  ]),
  confidence: z.enum(["low", "medium", "high"]),
  summary: z.string(),
  messageIds: z.array(z.string()),
  evidenceMessageIds: z.array(z.string()),
  followUp: z.string(),
};
export const outputShape = z.strictObject({
  observations: z.array(z.strictObject(observationShape)),
});
const localOutput = z.strictObject({
  observations: z
    .array(
      z.strictObject({
        ...observationShape,
        summary: z.string().trim().min(1).max(350),
        messageIds: z.array(z.string()).min(1).max(8),
        evidenceMessageIds: z.array(z.string()).max(2),
        followUp: z.string().trim().min(1).max(250),
      }),
    )
    .max(6),
});

export type Observation = z.infer<typeof outputShape>["observations"][number];
export type Finding = Omit<Observation, "evidenceMessageIds"> & {
  evidence: { messageId: string; excerpt: string }[];
  source: "local" | "openai";
};

export interface Batch {
  targets: Message[];
  context: Message[];
}
export interface Analyzer {
  analyze(batch: Batch, signal?: AbortSignal): Promise<Finding[]>;
}

export function validateFindings(
  output: unknown,
  batch: Batch,
  source: Finding["source"],
): Finding[] {
  const targets = new Set(batch.targets.map((message) => message.id));
  const available = new Map(
    [...batch.context, ...batch.targets].map((message) => [
      message.id,
      message,
    ]),
  );
  return localOutput
    .parse(output)
    .observations.map(({ evidenceMessageIds, ...observation }) => {
      const refs = new Set(observation.messageIds);
      if (
        ![...refs].some((id) => targets.has(id)) ||
        [...refs].some((id) => !available.has(id)) ||
        evidenceMessageIds.some(
          (id) => !refs.has(id) || !available.get(id)?.text,
        )
      ) {
        throw new Error("Analysis contained invalid message references");
      }
      return {
        ...observation,
        source,
        evidence: [...new Set(evidenceMessageIds)].map((messageId) => ({
          messageId,
          excerpt: redactText(available.get(messageId)?.text ?? "")
            .replace(/\s+/g, " ")
            .slice(0, 120),
        })),
      };
    });
}
