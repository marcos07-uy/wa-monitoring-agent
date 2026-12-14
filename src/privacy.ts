export function redactText(text: string) {
  return text
    .replace(/https?:\/\/[^\s]+/gi, "[enlace]")
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, "[correo]")
    .replace(/(?:\+?\d[ .()/-]?){7,}\d/g, "[número]")
    .replace(/\bsk-[\w-]{16,}\b/g, "[clave]")
    .replace(/[\p{Cc}\p{Cf}]/gu, " ");
}
