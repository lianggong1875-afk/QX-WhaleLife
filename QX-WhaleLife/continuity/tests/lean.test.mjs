import test from 'node:test';
import assert from 'node:assert/strict';
import {leanRequest} from '../../dialogue-study/native-frames.mjs';

const exact='【工具执行】不设固定调用轮数。围绕当前任务高效推进，完成后及时答复；明确受阻或继续尝试没有新信息时，说明已确认结果和未完成原因后结束。复用已有结果，不重复查询；不要盲目重试结果不确定的外部动作。需要排查时可自行使用inspect_execution按需查档，不必等待用户提出。';
test('only the exact host workflow shrinks; privilege, user data and tool protocol unchanged',()=>{
  const prompt='固定人格\n'+exact+'\n必要权限和来源\n'+exact;
  const turn={messages:[{role:'system',content:prompt},{role:'user',content:'晚安'}],tools:[{}],tool_choice:'auto'};
  const compact=leanRequest(turn,'晚安');
  assert.match(compact.messages[0].content,/固定人格\n【工具执行】不设固定/);
  assert.match(compact.messages[0].content,/必要权限和来源\n【工具执行】只在有需要且获准/);
  const standard={...turn,messages:[{role:'system',content:prompt+'\n【主干时间】UTC'},turn.messages[1]]};
  assert.match(leanRequest(standard,'晚安').messages[0].content,/只在有需要且获准.*\n【主干时间】UTC/s);
  assert.equal(compact.messages[1],turn.messages[1]);
  assert.equal(compact.tools,turn.tools);
  assert.equal(compact.tool_choice,'auto');
  assert.equal(leanRequest(turn,'帮我部署'),turn);
  assert.equal(leanRequest(turn,'修这个工具'),turn);
  assert.equal(leanRequest({...turn,messages:[{role:'system',content:prompt+'\n民间内容'}]},'晚安').messages[0].content,prompt+'\n民间内容');
});
