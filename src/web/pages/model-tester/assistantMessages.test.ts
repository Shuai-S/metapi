import { describe, expect, it } from 'vitest';
import { createLoadingAssistantMessage, MESSAGE_STATUS } from '../helpers/modelTesterSession.js';
import { applyAssistantDelta, applyAssistantSuccess, finishAssistantStream } from './assistantMessages.js';
import { parseAnyStreamDelta } from './assistantResponse.js';

describe('模型测试回复', () => {
  it('保留思考内容并忽略重复增量和完成事件中的全文', () => {
    const events = [
      { type: 'response.reasoning_summary_text.delta', delta: '先计算' },
      { type: 'response.output_text.delta', delta: '结果' },
      { type: 'response.output_text.delta', delta: '结果是 42' },
      { type: 'response.output_text.done', text: '结果是 42' },
      { type: 'response.completed' },
    ];
    const loading = createLoadingAssistantMessage();
    const replies = events.reduce(
      (messages, event) => applyAssistantDelta(messages, parseAnyStreamDelta(event)),
      [loading],
    );
    expect(finishAssistantStream(replies, false)[0]).toMatchObject({
      content: '结果是 42',
      reasoningContent: '先计算',
      status: MESSAGE_STATUS.COMPLETE,
      isReasoningExpanded: false,
      isThinkingComplete: true,
    });
    expect(loading.status).toBe(MESSAGE_STATUS.LOADING);
  });

  it('仅对仍在等待且没有内容的回复标记空回复错误', () => {
    const empty = finishAssistantStream([createLoadingAssistantMessage()], true);
    expect(empty[0]).toMatchObject({
      content: '空回复（上游未返回任何内容）',
      status: MESSAGE_STATUS.ERROR,
    });
    expect(finishAssistantStream(empty, true)).toBe(empty);
    const reasoning = applyAssistantDelta([createLoadingAssistantMessage()], { reasoningDelta: '推理' });
    expect(finishAssistantStream(reasoning, true)[0].status).toBe(MESSAGE_STATUS.COMPLETE);
  });

  it.each([
    { choices: [{ message: { content: '<think>分析</think>答案' } }] },
    { type: 'message', content: [{ type: 'thinking', thinking: '分析' }, { type: 'text', text: '答案' }] },
    { output: [{ type: 'reasoning', summary_text: '分析' }, { type: 'output_text', text: '答案' }] },
    { candidates: [{ content: { parts: [{ thought: true, text: '分析' }, { text: '答案' }] } }] },
  ])('兼容不同协议的非流式回复 %#', (response) => {
    expect(applyAssistantSuccess([createLoadingAssistantMessage()], response)[0]).toMatchObject({
      content: '答案',
      reasoningContent: '分析',
      status: MESSAGE_STATUS.COMPLETE,
    });
  });
});
