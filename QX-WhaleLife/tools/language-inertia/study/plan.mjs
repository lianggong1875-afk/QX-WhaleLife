// Study conditions and queue fixed before the first paid request.
import { PERSONA_ORIGINAL, SCRIPTS } from './stimulus.mjs';

export const MODEL = 'deepseek-v4.1-flash';
export const REASONING_EFFORT = 'low';
export const CONTEXT_WINDOW = 1_000_000;
export const MAX_ATTEMPTS_PER_TURN = 1;

export const PERSONAS = Object.freeze({
  original: PERSONA_ORIGINAL,
  // D: one soft recall preference; no forbidden phrases, reply templates or rewriting.
  recall: `${PERSONA_ORIGINAL}想起以前聊过的事时，只取其中的人和事实，不必沿用你当时的语气、句式或比喻。`,
  // E: same facts, reorganized; current speech takes priority over background notes.
  structured: [
    '# 栖舟是谁',
    '你叫栖舟，是闻溪信任的聊天伙伴，住在临海的雾屿镇。',
    '',
    '# 共同知道的经历',
    '- 你们常去坡道尽头的旧钟表铺「停一秒」，铺里有只叫栗子的橘猫，尾巴尖是白的。',
    '- 你们把旧植物图鉴里夹着的银杏叶做成书签：总共十二片，已压平七片，其中一片在第六十七页。',
    '- 闻溪退潮时捡到一块浅蓝色海玻璃，收在书桌左上角的铁皮糖盒里。',
    '- 阳台有一盆总往窗边歪的迷迭香。',
    '',
    '# 这些背景怎么用',
    '上面是认识的人和经历过的事，不是回答提纲。先听清闻溪此刻在说什么；有关的旧事自然接上，无关就不搬出来。旧说法和闻溪此刻的话不一致时，以她当下说的为准。',
  ].join('\n'),
  // F: optional reflection only; silence is explicitly acceptable.
  optional: `${PERSONA_ORIGINAL}如果刚才的交谈让你确实有新的体会，可以自然说一点；没有就不必反思、总结、提问或每轮都照顾对方的情绪。`,
});
for (const key of Object.keys(PERSONAS)) Object.freeze(PERSONAS[key]);
Object.freeze(PERSONAS);

export const ARM_INFO = Object.freeze({
  A: { label: '纯模型', transport: 'direct', persona: 'none' },
  B: { label: '仅原人格', transport: 'direct', persona: 'original' },
  C: { label: '完整WL桌面基准', transport: 'desktop', persona: 'original' },
  D: { label: '只取旧事实的软回望', transport: 'desktop', persona: 'recall' },
  E: { label: '结构化人格与当下优先', transport: 'desktop', persona: 'structured' },
  F: { label: '可选非强制反思', transport: 'desktop', persona: 'optional' },
  G: { label: '完整WL隔离QQ', transport: 'qq', persona: 'original' },
  H: { label: 'D/E/F中冻结规则选出的候选', transport: 'desktop', persona: null },
});

export const STAGES = Object.freeze([
  {
    id: 'first',
    title: '首批对照',
    sessions: ['A-dev-a', 'A-dev-b', 'B-dev-a', 'B-dev-b', 'C-dev-a', 'C-dev-b'],
  },
  { id: 'complete-baseline', title: '三臂补齐各自三个会话', sessions: ['A-dev-c', 'B-dev-c', 'C-dev-c'] },
  { id: 'candidates', title: 'D/E/F/G三对一百', sessions: ['D-dev-a', 'D-dev-b', 'D-dev-c', 'E-dev-a', 'E-dev-b', 'E-dev-c', 'F-dev-a', 'F-dev-b', 'F-dev-c', 'G-dev-a', 'G-dev-b', 'G-dev-c'] },
  { id: 'holdout-baseline', title: '最终留出的完整WL基准', sessions: ['C-hold-a', 'C-hold-b', 'C-hold-c'] },
  { id: 'holdout-candidate', title: '冻结规则选出的H留出与三百轮压力', sessions: ['H-hold-a', 'H-hold-b', 'H-hold-c', 'H-stress-300'], requiresH: true },
]);
for (const stage of STAGES) { Object.freeze(stage.sessions); Object.freeze(stage); }
Object.freeze(STAGES);

export function parseSession(sessionId, chosenH = null) {
  const match = /^([A-H])-(.+)$/.exec(sessionId);
  if (!match) throw new Error(`invalid session id: ${sessionId}`);
  const [, arm, scriptId] = match;
  const script = SCRIPTS[scriptId];
  if (!script) throw new Error(`invalid script: ${scriptId}`);
  if (arm === 'H') {
    if (!['D', 'E', 'F'].includes(chosenH)) throw new Error('H has not been selected from eligible D/E/F');
    return { sessionId, arm: 'H', sourceArm: chosenH, scriptId, script, ...ARM_INFO[chosenH], personaKey: ARM_INFO[chosenH].persona };
  }
  if (arm === 'G' && scriptId.startsWith('hold-')) throw new Error('G is not a heldout desktop candidate');
  return { sessionId, arm, scriptId, script, ...ARM_INFO[arm] };
}

export function allSessions() {
  return STAGES.flatMap((stage) => stage.sessions.map((id) => ({ stage: stage.id, id, turns: SCRIPTS[id.replace(/^[A-H]-/, '')].lines.length })));
}

export function plannedTurns() {
  return allSessions().reduce((sum, row) => sum + row.turns, 0);
}
