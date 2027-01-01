// Server-Sent Events: escribir los eventos del asistente y leer el stream de Gemini (alt=sse).

// Un evento SSE. El JSON va en una sola línea data: porque JSON.stringify escapa los saltos de línea.
export function encodeSseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

// Devuelve el contenido de las líneas data: de un bloque SSE, o null si no tiene ninguna.
export function sseDataFromBlock(block: string): string | null {
  const lines: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const value = line.slice(5);
    lines.push(value.startsWith(" ") ? value.slice(1) : value);
  }
  return lines.length > 0 ? lines.join("\n") : null;
}

// Va emitiendo el texto de cada evento data: a medida que llega el stream. Los bloques van separados por línea vacía.
export async function* readSseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const blocks = buffer.split(/\r?\n\r?\n/);
      // El último bloque puede estar incompleto: se guarda para la siguiente lectura.
      buffer = blocks.pop() ?? "";
      for (const block of blocks) {
        const data = sseDataFromBlock(block);
        if (data !== null) yield data;
      }
    }

    buffer += decoder.decode();
    const data = buffer.trim() === "" ? null : sseDataFromBlock(buffer);
    if (data !== null) yield data;
  } finally {
    reader.releaseLock();
  }
}
