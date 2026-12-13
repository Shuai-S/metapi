import {
  MESSAGE_STATUS,
  createMessage,
  finalizeIncompleteMessage,
  findLastLoadingAssistantIndex,
  type ChatMessage,
} from '../helpers/modelTesterSession.js';
import { extractAssistantResult } from './assistantResponse.js';

const replaceMessageAt = (messages: ChatMessage[], index: number, nextMessage: ChatMessage): ChatMessage[] => [
  ...messages.slice(0, index),
  nextMessage,
  ...messages.slice(index + 1),
];

export const applyAssistantSuccess = (messages: ChatMessage[], result: unknown): ChatMessage[] => {
  const { content, reasoningContent } = extractAssistantResult(result);
  const targetIndex = findLastLoadingAssistantIndex(messages);

  if (targetIndex === -1) {
    return [...messages, createMessage('assistant', content, {
      status: MESSAGE_STATUS.COMPLETE,
      reasoningContent: reasoningContent || null,
      isThinkingComplete: true,
      isReasoningExpanded: false,
      hasAutoCollapsed: true,
    })];
  }

  const current = messages[targetIndex];
  return replaceMessageAt(messages, targetIndex, {
    ...current,
    content,
    reasoningContent: reasoningContent || null,
    status: MESSAGE_STATUS.COMPLETE,
    isThinkingComplete: true,
    isReasoningExpanded: false,
    hasAutoCollapsed: true,
  });
};

export const applyAssistantError = (messages: ChatMessage[], errorMessage: string): ChatMessage[] => {
  const targetIndex = findLastLoadingAssistantIndex(messages);
  if (targetIndex === -1) {
    return [...messages, createMessage('assistant', errorMessage, {
      status: MESSAGE_STATUS.ERROR,
      isThinkingComplete: true,
    })];
  }

  const current = messages[targetIndex];
  return replaceMessageAt(messages, targetIndex, {
    ...current,
    content: errorMessage,
    status: MESSAGE_STATUS.ERROR,
    isThinkingComplete: true,
  });
};

export const applyAssistantStopped = (messages: ChatMessage[]): ChatMessage[] => {
  const targetIndex = findLastLoadingAssistantIndex(messages);
  if (targetIndex === -1) return messages;

  const current = messages[targetIndex];
  return replaceMessageAt(messages, targetIndex, finalizeIncompleteMessage({
    ...current,
    content: current.content || 'Generation stopped.',
  }));
};

export const applyAssistantDelta = (
  messages: ChatMessage[],
  delta: { contentDelta?: string; reasoningDelta?: string },
): ChatMessage[] => {
  const targetIndex = findLastLoadingAssistantIndex(messages);
  if (targetIndex === -1) return messages;

  const current = messages[targetIndex];
  let next: ChatMessage = {
    ...current,
    status: MESSAGE_STATUS.INCOMPLETE,
  };

  const toIncrementalText = (existingText: string, incomingText?: string): string => {
    if (!incomingText) return '';
    if (!existingText) return incomingText;

    if (incomingText === existingText) return '';
    if (incomingText.startsWith(existingText)) {
      return incomingText.slice(existingText.length);
    }
    if (existingText.endsWith(incomingText)) return '';

    const maxOverlap = Math.min(existingText.length, incomingText.length);
    const MIN_OVERLAP = 8;
    for (let overlap = maxOverlap; overlap >= MIN_OVERLAP; overlap -= 1) {
      if (existingText.slice(-overlap) === incomingText.slice(0, overlap)) {
        return incomingText.slice(overlap);
      }
    }

    return incomingText;
  };

  if (delta.reasoningDelta) {
    const existingReasoning = next.reasoningContent || '';
    const reasoningAppend = toIncrementalText(existingReasoning, delta.reasoningDelta);
    if (reasoningAppend) {
      next = {
        ...next,
        reasoningContent: existingReasoning + reasoningAppend,
        isThinkingComplete: false,
      };
    }
  }

  if (delta.contentDelta) {
    const existingContent = next.content;
    const contentAppend = toIncrementalText(existingContent, delta.contentDelta);
    if (!contentAppend) {
      return replaceMessageAt(messages, targetIndex, next);
    }

    const hasReasoning = Boolean(next.reasoningContent);
    const shouldAutoCollapse = hasReasoning && !next.hasAutoCollapsed;
    next = {
      ...next,
      content: existingContent + contentAppend,
      isReasoningExpanded: shouldAutoCollapse ? false : next.isReasoningExpanded,
      hasAutoCollapsed: shouldAutoCollapse || next.hasAutoCollapsed,
    };
  }

  return replaceMessageAt(messages, targetIndex, next);
};

export function finishAssistantStream(messages: ChatMessage[], emptyOutput: boolean): ChatMessage[] {
  const idx = findLastLoadingAssistantIndex(messages);
  if (idx === -1) return messages;
  const finalized = finalizeIncompleteMessage(messages[idx]);
  if (emptyOutput && !finalized.content.trim() && !(finalized.reasoningContent || '').trim()) {
    return replaceMessageAt(messages, idx, {
      ...finalized,
      content: '空回复（上游未返回任何内容）',
      status: MESSAGE_STATUS.ERROR,
      isThinkingComplete: true,
    });
  }
  return replaceMessageAt(messages, idx, {
    ...finalized,
    status: MESSAGE_STATUS.COMPLETE,
    isThinkingComplete: true,
  });
}
