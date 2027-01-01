import type { McpCaller } from "../mcp/run-tool";

// Etiqueta del asistente en la bitácora y en las propuestas pendientes.
export const ASSISTANT_ACTOR_LABEL = "Asistente Lino";

// El asistente usa la sesión del usuario: mismos permisos que la web, con el actor gemini_assistant.
// Sin token personal, así que tokenId es null.
export function assistantCaller(userId: string): McpCaller {
  return {
    userId,
    tokenId: null,
    label: ASSISTANT_ACTOR_LABEL,
    scopes: ["lino:read", "lino:write"],
    actorType: "gemini_assistant",
  };
}
