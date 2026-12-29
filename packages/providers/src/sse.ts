export interface SseMessage {
  readonly event?: string;
  readonly data: string;
}

/**
 * Parses a Server-Sent Events (SSE) byte stream incrementally with AbortSignal support.
 */
export async function* parseSseStream(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<SseMessage> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let currentEvent: string | undefined;
  let dataLines: string[] = [];

  const flush = (): SseMessage | undefined => {
    if (dataLines.length === 0 && currentEvent === undefined) {
      return undefined;
    }
    const msg: SseMessage = {
      ...(currentEvent !== undefined ? { event: currentEvent } : {}),
      data: dataLines.join('\n'),
    };
    currentEvent = undefined;
    dataLines = [];
    return msg;
  };

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        return;
      }
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const rawLine = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

        if (line === '') {
          const msg = flush();
          if (msg) {
            yield msg;
          }
        } else if (line.startsWith(':')) {
          // SSE comment line; ignore.
        } else {
          const colonIdx = line.indexOf(':');
          const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
          let fieldValue = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
          if (fieldValue.startsWith(' ')) {
            fieldValue = fieldValue.slice(1);
          }
          if (field === 'event') {
            currentEvent = fieldValue;
          } else if (field === 'data') {
            dataLines.push(fieldValue);
          }
        }

        newlineIdx = buffer.indexOf('\n');
      }
    }

    if (buffer.length > 0) {
      const line = buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
      if (line.startsWith('data:')) {
        let val = line.slice(5);
        if (val.startsWith(' ')) val = val.slice(1);
        dataLines.push(val);
      } else if (line.startsWith('event:')) {
        let val = line.slice(6);
        if (val.startsWith(' ')) val = val.slice(1);
        currentEvent = val;
      }
    }
    const finalMsg = flush();
    if (finalMsg) {
      yield finalMsg;
    }
  } finally {
    reader.releaseLock();
  }
}
