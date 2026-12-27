import test from 'node:test';
import assert from 'node:assert/strict';
import { projectPrivateHistory } from './qx-prompts.mjs';

test('private history quotes older paragraphs losslessly without touching the current tool exchange', () => {
  const poem = '第一行。\n\n第二行。';
  const messages = [
    { role: 'system', content: 'voice' },
    { role: 'user', content: poem },
    { role: 'assistant', content: poem },
    { role: 'user', content: '继续' },
    { role: 'assistant', content: poem },
    { role: 'user', content: '刚才聊到哪了' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'x' }] },
    { role: 'tool', tool_call_id: 'x', content: poem },
  ];
  const original = structuredClone(messages);
  for (const channel of ['desktop', 'qq-owner']) {
    const qxPrompt = { channel, inputFromEnd: 3 };
    const result = projectPrivateHistory({ messages, qxPrompt }).messages;
    assert.equal(result[1], messages[1]);
    assert.equal(result[2].role, 'assistant');
    assert.equal(JSON.parse(result[2].content).千星当时的发言, poem);
    assert.equal(result[4], messages[4]);
    assert.equal(result[5].role, 'system');
    assert.deepEqual(result.slice(-3), messages.slice(-3));
  }
  assert.deepEqual(messages, original);
  for (const channel of ['qq-group', 'diary', 'memory']) {
    const request = { messages, qxPrompt: { channel, inputFromEnd: 3 } };
    assert.equal(projectPrivateHistory(request), request);
  }
});
