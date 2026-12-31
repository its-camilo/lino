import type { McpScope } from "@lino/contracts";

// lino:write incluye lectura. Un token con escritura siempre puede leer, aunque no lo pidiera.
export function normalizeScopes(scopes: readonly McpScope[]): McpScope[] {
  const set = new Set<McpScope>(scopes);
  if (set.has("lino:write")) set.add("lino:read");
  return (["lino:read", "lino:write"] as const).filter((scope) => set.has(scope));
}

export function hasScope(granted: readonly McpScope[], required: McpScope): boolean {
  if (required === "lino:read") return granted.includes("lino:read") || granted.includes("lino:write");
  return granted.includes("lino:write");
}
