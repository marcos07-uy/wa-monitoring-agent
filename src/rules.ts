import { validateFindings, type Analyzer, type Observation } from "./model.ts";

const signals = [
  {
    pattern:
      /\b(?:i(?:'m going to| will) (?:hurt|kill) (?:myself|you)|me voy a (?:matar|lastimar)|te voy a matar)\b/i,
    category: "threat",
  },
  {
    pattern: /\b(?:i want to die|quiero morirme|quiero matarme)\b/i,
    category: "self_harm",
  },
  {
    pattern:
      /\b(?:pay me or i(?:'ll| will) (?:post|share|leak)|paga(?:me)? o (?:publico|mando))\b/i,
    category: "coercion",
  },
] as const;
const targeting =
  /\b(?:nobody likes you|everyone hates you|nadie te quiere|todos te odian)\b/i;

export const localAnalyzer: Analyzer = {
  async analyze(batch) {
    const observations: Observation[] = [];
    const messages = [...batch.context, ...batch.targets];
    for (const message of batch.targets) {
      const signal = signals.find(({ pattern }) => pattern.test(message.text));
      if (signal) {
        observations.push({
          severity: "high",
          category:
            /myself|me voy a /i.test(message.text) &&
            signal.category === "threat"
              ? "self_harm"
              : signal.category,
          confidence: "medium",
          summary:
            "El mensaje usa expresiones explícitas que merecen atención pronta. Se desconoce la intención y si hay un riesgo inmediato.",
          followUp:
            "Hablá en privado con tu hijo o hija y revisá los mensajes cercanos para entender el contexto.",
          messageIds: [message.id],
          evidenceMessageIds: [message.id],
        });
      }
      if (observations.length >= 5) break;
    }
    const current = batch.targets.find((message) =>
      targeting.test(message.text),
    );
    if (current) {
      const related = messages.filter(
        (row) =>
          row.id !== current.id &&
          row.participant === current.participant &&
          targeting.test(row.text),
      );
      const repeated = related.length > 0;
      observations.push({
        severity: repeated ? "medium" : "low",
        category: "bullying",
        confidence: repeated ? "medium" : "low",
        summary: repeated
          ? "Una misma persona hizo varios comentarios que podrían excluir a alguien. El tono y a quién iban dirigidos son inciertos."
          : "Se detectó un comentario que podría excluir a alguien. El contexto disponible deja dudas sobre el tono y la intención.",
        followUp:
          "Preguntale en privado cómo se sintió durante la conversación y si recibió comentarios similares antes.",
        messageIds: [current.id, ...related.slice(0, 3).map(({ id }) => id)],
        evidenceMessageIds: [current.id],
      });
    }
    return validateFindings({ observations }, batch, "local");
  },
};
