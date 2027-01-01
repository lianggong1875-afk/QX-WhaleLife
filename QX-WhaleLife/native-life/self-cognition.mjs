/** 派生千星轻量自我认知与资料计数缓存视图，绝不包含日记或信件正文；不拥有权威事实，数据只读自 memory 与 assets。 */
// A small, derived view of what QX can know about herself. It owns no facts:
// memories, notebooks, the asset vault and the host remain authoritative.
// The view contains identities and inventory counts, never diary/letter bodies.

const textLimit = (value, max = 60) => [...String(value ?? '').trim()].slice(0, max).join('');

/**
 * @param {{memory: any, assets?: () => any, now?: () => number, ttlMs?: number, model?: () => any}} sources
 */
export function openSelfCognition({ memory, assets = () => null, now = Date.now, ttlMs = 15_000, model = () => null }) {
  let cached = null;
  let readAt = -Infinity;

  function readAssets() {
    try { return assets() ?? null; } catch { return { available: false }; }
  }

  function build() {
    let rows = [];
    let state = null;
    try {
      rows = memory.records() ?? [];
      state = memory.status();
    } catch {
      // A temporary read failure is not evidence that memories were erased.
      return { schema: 'qx-self-cognition/1', available: false, note: '本机记忆暂时无法读取；不能据此说没有过去或资料。' };
    }
    const active = rows.filter(row => row && row.active !== false && row.status === 'current');
    const counts = {};
    for (const row of active) counts[row.kind] = (counts[row.kind] ?? 0) + 1;
    // Only one concise identity and relationship fact stay resident. Events,
    // preferences, commitments and histories remain behind on-demand recall.
    const residentFact = (kind) => {
      const rowsOfKind = active.filter(row => row.kind === kind);
      if (kind === 'relationship') {
        const pair = rowsOfKind.find(row => /千夏/.test(row.text) && !/^星歌/u.test(String(row.text).trim())) ?? rowsOfKind[0];
        return pair ? textLimit(pair.text) : undefined;
      }
      return rowsOfKind.slice(0, 1).map(row => textLimit(row.text))[0];
    };
    const inventory = readAssets();
    const accessible = inventory?.available === false ? null : inventory ?? null;
    let currentModel = null;
    try {
      currentModel = model();
    } catch {
      console.warn('[self-cognition] current model unavailable');
    }
    return {
      schema: 'qx-self-cognition/1',
      available: true,
      identity: residentFact('identity') ?? '我是千星；模型是能力的一部分，不等于我的来路、记忆或人格。',
      relationship: residentFact('relationship') ?? '千夏是与我共同生活、彼此认识的人；具体关系以有效记忆和当前对话为准。',
      model: currentModel ?? undefined,
      experiences: { total: active.length - (counts.identity ?? 0) - (counts.relationship ?? 0), byKind: counts },
      assets: accessible,
      boundary: '这里只列身份、关系和目录；经历与资料正文按需查询，存在不等于已读；读不到或未列出不等于不存在。',
    };
  }

  function brief({ refresh = false } = {}) {
    const at = now();
    if (!refresh && cached && at >= readAt && at - readAt < ttlMs) return cached;
    cached = build();
    readAt = at;
    return cached;
  }
  // Conversation context gets an even smaller projection. Detailed inventory
  // stays in brief()/its authoritative store; zero counts are omitted here so
  // the short resident note leaves room for recall of an actual experience.
  function contextValue() {
    const b = brief();
    if (!b.available)return {类别: '自我认识暂不可读', 说明: b.note};
    const counts = {};
    for (const key of ['私人信件', '小屋档案', '图片', '声音', '文本与结构化资料']) {
      const value = b.assets?.[key];
      if (value !== undefined && value !== false && value !== 0)counts[key] = value;
    }
    return {类别: '千星自我认识与资料目录', 身份: b.identity, 关系: b.relationship,
      经历条数: b.experiences.total, 资产计数: counts};
  }
  return Object.freeze({ brief, contextValue, invalidate() { cached = null; readAt = -Infinity; } });
}
