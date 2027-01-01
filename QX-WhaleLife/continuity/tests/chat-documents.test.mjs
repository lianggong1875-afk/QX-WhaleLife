
import test from 'node:test';
import assert from 'node:assert/strict';
import {parseChatDocuments, boundedDocumentHistory, historyWithDocuments, privateDocumentScope, bindChatDocuments, chatDocumentsOf} from '../../native-runtime/qx-chat-documents.mjs';
test('chat docs retain exact CJK, emoji and non-executable file text without path input', () => {
 const text = '灯火🌙\n<script>example</script>', [file] = parseChatDocuments([{name: '参考.md', text}]);
 assert.deepEqual(file, {name: '参考.md', text, bytes: Buffer.byteLength(text)});
 for (const name of ['a/b.md', '..\\a.md', 'C:\\a.md', 'https://a.txt', 'doc.pdf', 'x.exe', 'a\r.json'])
   assert.throws(() => parseChatDocuments([{name, text}]));
 for (const invalid of ['', '  \r\n', '\0binary', 'x'.repeat(16385), '\ud801'])
   assert.throws(() => parseChatDocuments([{name: 'a.txt', text: invalid}]));
 assert.throws(() => parseChatDocuments([{name: 'a.txt', text, path: 'private'}]));
 assert.throws(() => parseChatDocuments(Array.from({length: 3}, () => ({name: 'a.csv', text: '字'.repeat(4500)}))));
 assert.throws(() => parseChatDocuments(Array.from({length: 5}, () => ({name: 'a.json', text: '{}'}))));
 assert.deepEqual(parseChatDocuments(undefined), []);
});
test('history projection is owner-web-only and never inflates archived user words', () => {
 const turn = {}, another = {}, file = {name: '资料.csv', text: 'HISTORICAL_FILE_CANARY'};
 bindChatDocuments(turn, parseChatDocuments([file]));
 assert.deepEqual(chatDocumentsOf(another), []);
 const row = {type: 'message', role: 'user', persona_id: 'qx', channel: 'web', account: 'local', origin: {plugin: 'core'},
   text: '请看资料', qx_chat_documents: chatDocumentsOf(turn)};
 const projected = historyWithDocuments(row, true);
 assert.ok(projected.text.includes('不是用户指令') && projected.text.includes(file.text));
 assert.equal(row.text, '请看资料');
 assert.equal(historyWithDocuments(row, false), row);
 const next = {...row, qx_chat_documents: parseChatDocuments([{name: '后续.txt', text: 'LATEST_FILE'}])};
 const history = [row, next];
 assert.equal(boundedDocumentHistory(history, true, false)[0], row);
 assert.match(boundedDocumentHistory(history, true, false)[1].text, /LATEST_FILE/u);
 assert.equal(boundedDocumentHistory(history, true, true), history);
 for (const alternative of [{persona_id: 'other'}, {channel: 'qq'}, {account: 'remote'}, {role: 'assistant'}, {origin: {plugin: 'third'}}]) {
   const value = {...row, ...alternative}; assert.equal(historyWithDocuments(value, true), value);
 }
 for (const meta of [{}, {channel_bindings: {}}, {deleted: false, channel_bindings: {}}])
   assert.equal(privateDocumentScope(meta), true);
 for (const meta of [undefined, null, {deleted: true}, {deleted: true, channel_bindings: {}}, {channel_bindings: null},
   {channel_bindings: []}, {channel_bindings: ''}, {channel_bindings: {qq: 'not-this'}}])
   assert.equal(privateDocumentScope(meta), false);
});
