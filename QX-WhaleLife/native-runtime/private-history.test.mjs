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
    assert.equal(result[5].content.includes('QQ 对话没有画面'), channel === 'qq-owner');
    assert.deepEqual(result.slice(-3), messages.slice(-3));
  }
  assert.deepEqual(messages, original);
  for (const channel of ['qq-group', 'diary', 'memory']) {
    const request = { messages, qxPrompt: { channel, inputFromEnd: 3 } };
    assert.equal(projectPrivateHistory(request), request);
  }
});

test('perception follows the current user payload, even without a prior assistant reply', () => {
  const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,fixture' } };
  const typed = { role: 'user', content: '我画了个风筝 [[img:example.png]]' };
  const photo = { role: 'user', content: [{ type: 'text', text: '这张呢' }, image] };
  const tail = [{ role: 'assistant', tool_calls: [{ id: 'a' }] }, { role: 'tool', tool_call_id: 'a', content: [image] }];
  const project = (messages, inputFromEnd = 1) => projectPrivateHistory({
    qxPrompt: { channel: 'desktop', inputFromEnd }, messages,
  }).messages;
  const first = project([typed]);
  assert.match(first[0].content, /没有画面/);
  assert.equal(first[1], typed);
  assert.match(project([photo])[0].content, /附有图片/);
  const after = project([photo, typed, ...tail], 3);
  assert.match(after[1].content, /没有画面/);
  assert.deepEqual(after.slice(-3), [typed, ...tail]);
});
