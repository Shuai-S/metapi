import { processThinkTags } from '../helpers/modelTesterSession.js';

export const formatJson = (value: unknown): string => {
  if (typeof value === 'string') {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
};

export const extractErrorMessage = (error: unknown): string => {
  const data = error as any;
  return data?.error?.message || data?.message || 'request failed';
};

const extractClaudeMessageContent = (result: any): { content: string; reasoningContent: string } => {
  const blocks = Array.isArray(result?.content) ? result.content : [];
  const contentParts: string[] = [];
  const reasoningParts: string[] = [];

  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      contentParts.push(block.text);
      continue;
    }
    if (block.type === 'thinking' && typeof block.thinking === 'string') {
      reasoningParts.push(block.thinking);
      continue;
    }
    if (typeof block.text === 'string') {
      contentParts.push(block.text);
    }
  }

  return {
    content: contentParts.join(''),
    reasoningContent: reasoningParts.join('\n\n'),
  };
};

const extractResponsesContent = (result: any): { content: string; reasoningContent: string } => {
  const contentParts: string[] = [];
  const reasoningParts: string[] = [];

  const pushContent = (value: unknown) => {
    if (typeof value === 'string' && value.length > 0) contentParts.push(value);
  };
  const pushReasoning = (value: unknown) => {
    if (typeof value === 'string' && value.length > 0) reasoningParts.push(value);
  };

  const directOutputText = result?.output_text;
  if (typeof directOutputText === 'string') {
    pushContent(directOutputText);
  } else if (Array.isArray(directOutputText)) {
    for (const item of directOutputText) {
      if (typeof item === 'string') {
        pushContent(item);
        continue;
      }
      if (item && typeof item === 'object' && typeof (item as any).text === 'string') {
        pushContent((item as any).text);
      }
    }
  }

  const outputs = Array.isArray(result?.output)
    ? result.output
    : (result && typeof result === 'object' && (Array.isArray(result?.content) || typeof result?.type === 'string'))
      ? [result]
      : [];
  for (const item of outputs) {
    if (!item || typeof item !== 'object') continue;
    const itemType = typeof item.type === 'string' ? item.type : '';

    if (itemType === 'output_text') {
      pushContent(item.text);
      continue;
    }

    if (itemType === 'reasoning') {
      if (typeof item.summary_text === 'string') pushReasoning(item.summary_text);
      if (typeof item.reasoning === 'string') pushReasoning(item.reasoning);
      if (Array.isArray(item.summary)) {
        for (const summaryItem of item.summary) {
          if (summaryItem && typeof summaryItem === 'object' && typeof (summaryItem as any).text === 'string') {
            pushReasoning((summaryItem as any).text);
          }
        }
      }
    }

    const content = Array.isArray((item as any).content) ? (item as any).content : [];
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      const blockType = typeof (block as any).type === 'string' ? (block as any).type : '';
      if (blockType === 'output_text' || blockType === 'text') {
        pushContent((block as any).text);
        continue;
      }
      if (blockType.includes('reasoning')) {
        pushReasoning((block as any).text);
      }
    }
  }

  return {
    content: contentParts.join(''),
    reasoningContent: reasoningParts.join('\n\n'),
  };
};

export const extractAssistantResult = (result: unknown): { content: string; reasoningContent: string } => {
  const data = result as any;
  let content = '';
  let reasoning = '';

  if (Array.isArray(data?.choices)) {
    const choice = data.choices[0];
    const maybeContent = choice?.message?.content ?? choice?.text ?? '';
    content = typeof maybeContent === 'string'
      ? maybeContent
      : Array.isArray(maybeContent)
        ? maybeContent
          .map((item) => item?.text ?? '')
          .join('')
        : '';
    reasoning = choice?.message?.reasoning_content || choice?.message?.reasoning || '';
  } else if (data?.type === 'message' && Array.isArray(data?.content)) {
    const parsedClaude = extractClaudeMessageContent(data);
    content = parsedClaude.content;
    reasoning = parsedClaude.reasoningContent;
  } else if (data?.object === 'response' || Array.isArray(data?.output) || typeof data?.output_text === 'string') {
    const parsedResponses = extractResponsesContent(data);
    content = parsedResponses.content;
    reasoning = parsedResponses.reasoningContent;
  } else if (Array.isArray(data?.candidates)) {
    const parts = data?.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
      content = parts
        .filter((item: any) => !(item?.thought === true))
        .map((item: any) => (typeof item?.text === 'string' ? item.text : ''))
        .join('');
      reasoning = parts
        .filter((item: any) => item?.thought === true)
        .map((item: any) => (typeof item?.text === 'string' ? item.text : ''))
        .join('');
    }
  }

  const processed = processThinkTags(content, reasoning);

  if (!processed.content && processed.reasoningContent) {
    return {
      content: '[Only reasoning returned]',
      reasoningContent: processed.reasoningContent,
    };
  }
  if (!processed.content && !processed.reasoningContent) {
    return {
      content: formatJson(result),
      reasoningContent: '',
    };
  }

  return processed;
};

export const parseStreamErrorText = async (response: Response): Promise<string> => {
  try {
    const text = await response.text();
    if (!text) return `HTTP ${response.status}`;
    try {
      const parsed = JSON.parse(text);
      return extractErrorMessage(parsed);
    } catch {
      return text;
    }
  } catch {
    return `HTTP ${response.status}`;
  }
};

export const parseAnyStreamDelta = (eventPayload: any): {
  contentDelta?: string;
  reasoningDelta?: string;
  done?: boolean;
} => {
  if (!eventPayload || typeof eventPayload !== 'object') return {};

  if (eventPayload.type === 'response.failed' || eventPayload.response?.status === 'failed') {
    throw new Error(extractErrorMessage(eventPayload.response || eventPayload));
  }

  if (Array.isArray(eventPayload.choices)) {
    const choice = eventPayload.choices[0];
    const delta = choice?.delta || {};
    const reasoningDelta = typeof delta.reasoning_content === 'string'
      ? delta.reasoning_content
      : typeof delta.reasoning === 'string'
        ? delta.reasoning
        : '';
    const contentDelta = typeof delta.content === 'string'
      ? delta.content
      : typeof choice?.message?.content === 'string'
        ? choice.message.content
        : '';

    return {
      contentDelta: contentDelta || undefined,
      reasoningDelta: reasoningDelta || undefined,
      done: Boolean(choice?.finish_reason),
    };
  }

  if (typeof eventPayload.type === 'string') {
    // Responses stream emits a full-text summary again in several "done" events
    // (output_text.done/content_part.done/output_item.done/response.completed).
    // Treat those as structural events only; otherwise UI appends duplicate text.
    if (eventPayload.type === 'response.output_item.added' || eventPayload.type === 'response.output_item.done') {
      return {};
    }

    if (eventPayload.type === 'response.content_part.added' || eventPayload.type === 'response.content_part.done') {
      return {};
    }

    if (eventPayload.type === 'response.content_part.delta') {
      const delta = eventPayload.delta;
      if (typeof delta === 'string') return { contentDelta: delta || undefined };
      if (delta && typeof delta === 'object') {
        const parsed = extractResponsesContent(delta);
        if (parsed.content || parsed.reasoningContent) {
          return {
            contentDelta: parsed.content || undefined,
            reasoningDelta: parsed.reasoningContent || undefined,
          };
        }
        const text = typeof (delta as any).text === 'string' ? (delta as any).text : '';
        return { contentDelta: text || undefined };
      }
    }

    if (eventPayload.type === 'response.output_text.delta') {
      const text = typeof eventPayload.delta === 'string'
        ? eventPayload.delta
        : typeof eventPayload.text === 'string'
          ? eventPayload.text
          : '';
      return { contentDelta: text || undefined };
    }

    if (eventPayload.type === 'response.reasoning_summary_text.delta' || eventPayload.type === 'response.reasoning.delta') {
      const text = typeof eventPayload.delta === 'string'
        ? eventPayload.delta
        : typeof eventPayload.text === 'string'
          ? eventPayload.text
          : '';
      return { reasoningDelta: text || undefined };
    }

    if (eventPayload.type === 'response.output_text.done') return {};

    if (eventPayload.type === 'response.completed') {
      return { done: true };
    }

    if (eventPayload.type === 'content_block_delta') {
      const delta = eventPayload.delta || {};
      const deltaType = typeof delta.type === 'string' ? delta.type : '';
      const text = typeof delta.text === 'string' ? delta.text : '';
      if (deltaType === 'thinking_delta') {
        return { reasoningDelta: text || undefined };
      }
      return { contentDelta: text || undefined };
    }

    if (eventPayload.type === 'content_block_start') {
      const block = eventPayload.content_block || {};
      const text = typeof block.text === 'string' ? block.text : '';
      return { contentDelta: text || undefined };
    }

    if (eventPayload.type === 'message_delta') {
      const stopReason = eventPayload?.delta?.stop_reason || eventPayload?.stop_reason;
      return { done: Boolean(stopReason) };
    }

    if (eventPayload.type === 'message_stop') {
      return { done: true };
    }
  }

  if (Array.isArray(eventPayload.candidates)) {
    const parts = eventPayload?.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
      const reasoningDelta = parts
        .filter((item: any) => item?.thought === true)
        .map((item: any) => (typeof item?.text === 'string' ? item.text : ''))
        .join('');
      const contentDelta = parts
        .filter((item: any) => !(item?.thought === true))
        .map((item: any) => (typeof item?.text === 'string' ? item.text : ''))
        .join('');
      return {
        contentDelta: contentDelta || undefined,
        reasoningDelta: reasoningDelta || undefined,
        done: Boolean(eventPayload?.candidates?.[0]?.finishReason),
      };
    }
  }

  return {};
};
