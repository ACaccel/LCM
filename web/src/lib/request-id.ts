// crypto.randomUUID only exists in secure contexts (HTTPS or localhost); the
// console is also served over plain HTTP, so fall back to random bytes.
export function newRequestId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, "0")).join("");
}
