/** 私人记忆主题提取、禁忆轮次判定、目标排序与多路召回精选算法；仅消费单轮用户输入，默认不把全部导入笔记塞入上下文，依赖 format.mjs 与 letter-access.mjs。 */
// The private host supplies one user turn, not the previous transcript. We never
// rank source descriptions or append all of the imported notes by default.
import { folded } from "./format.mjs";
import { stripMetaPrefix, reportedClause, doubleNegClause, isScopedLetterNegation, quotePattern } from "./letter-access.mjs";

// 仅未指定主题的回顾才按历史类型选摘，带具体对象的仍需匹配。
const overviewPattern = /^(?:(?:你)?(?:还)?记得[, ]*)?(?:我们|咱们)?(?:之前|以前|过去|从前|先前|曾经)(?:我们|咱们)?(?:都|到底|究竟)?(?:发生|经历|做)(?:过|了)?(?:什么(?:事(?:情)?)?|哪些(?:事(?:情)?|经历))(?:吗|呢|啊)?\s*[?。.!]*$/u;
const pastOverview = /^(?:(?:你)?(?:还)?记得|(?:请)?回顾(?:一下)?|聊聊|说说)?[ ,]*(?:(?:以前|过去)的事(?:情)?|往事|(?:我们|咱们)(?:的)?共同经历)(?:吗|呢|啊)?\s*[?。.!]*$/u;
const isOverview = input => overviewPattern.test(input) || pastOverview.test(input);
export const historyOverview = query => typeof query === "string" && isOverview(folded(query));
const historyFrame = /(?:你?还?记得|(?:回顾|回忆)(?:一下)?|历史[:：]|(?:之前|以前|过去|当时|上次|那次|那天|那个|那家)(?:的)?|(?:发生|经历|做)(?:了|过|的)?(?:什么|哪些|那些)(?:事(?:情)?)?|的(?:经历|事件|往事|历史)(?=[\s\p{P}吗呢吧啊]|$)|\b(?:remember when|what happened)\b)/giu;

// The workbench and ledger both measure topics rather than question framing.
export function recallTopic(input) {
  const body = folded(input).replace(/[\s\p{P}吗呢吧啊]+$/u, "");
  const topic = body.replace(historyFrame, " ").trim();
  return { topic, framed: topic !== body };
}

const cues = {
  identity: /你是(?:谁|什么身份)|你叫(?:什么|啥)|你的?(?:名字|姓名|身份|自我认识)|自我介绍|介绍一下你自己|who are you|your name/iu,
  relationship: /我们(?:俩|两个)?(?:是|的)?(?:什么)?关系|你和我|我和你|你?(?:该|平时|会|怎么|要怎么)(?:叫|称呼)我|我是谁|我们的称呼|our relationship|call me/iu,
  preference: /我(?:更|最|一般|平时|通常|都|会|不)?(?:喜欢|习惯|爱吃|讨厌|偏好|想吃)|我的?(?:喜好|口味|偏好|习惯)|my favou?rite/iu,
  state: /我(?:最近|近来|这几天|这两天|现在|目前)(?:在|都|怎么样|什么|过得)|最近的?(?:状态|近况)|当前状态|近况如何/iu,
  commitment: /约定|约好|约了|安排|约过|未完成|没(?:有)?(?:做完|收尾|完成|办完)|说好|答应|待办|继续(?:昨天|上次)|承诺|有什么计划|appointment|promise/iu,
  history: /历史[:：]|还记得那次|那一次|过去的事|以前的事|往事|共同经历|我们曾经|昨天的?日记|昨天.*(?:做了|经历|发生|干了)|回顾|回忆|上次一起|remember when/iu,
};
const commonWords = /(?:我们|你们|他们|什么|怎么|知道|还有|时候|最近|一个|以前|当时|现在|那次|之前|昨天|喜欢|历史|记得|得我|我的|你的|那个|这件|没有|已经|是不是|还记|一起|告诉|天的|一下|一下子|可以|关于|这次|提到|上次|今天|明天|用户|不是|目前|应该|the|a|and|your|that|does|you|what|who|have|with|this|remember|can)/giu;
const stop = new RegExp("^" + commonWords.source + "$", "iu");
function terms(input) {
  const pieces = new Set();
  for (const word of input.match(/[\p{Script=Han}]+|[\p{Letter}\d_]+/gu) ?? []) {
    if (/\p{Script=Han}/u.test(word)) {
      const chars = Array.from(word);
      for (let n = 2; n <= 3; n++) {
        for (let i = 0; i + n <= chars.length; i++) {
          const gram = chars.slice(i, i + n).join("");
          if (!stop.test(gram)) pieces.add(gram);
        }
      }
    } else if (word.length >= 2 && !stop.test(word)) {
      pieces.add(word);
    }
    if (pieces.size > 150) break;
  }
  return pieces;
}
const segmenter = Intl.Segmenter.supportedLocalesOf("zh").length
  ? new Intl.Segmenter("zh", { granularity: "word" }) : null;
const namedPreference = topic => topicalTerms(topic.replace(cues.preference, "")).filter(word => word.length > 1);
const ACK = /^(?:嗯+[嗯啊哈哼哇呢]*|好+[呀啊呗吧的呢哇哒嗷]*|是的|对的?|没错|收到|了解了?|明白了?|行[呀啊的吧]?|可以了?|知道了|懂了|谢谢[你啦哦]?|谢[啦了]|多谢|辛苦了|拜拜|早上好|晚安[呀啊哦]?|哈哈+|呵呵+|你好|还行|确实|赞|OK|got it|sure|yes|no|right|yep|thanks|thank you|hiya|hello|good night|fine)$/iu;
const PUNCT_ONLY = /^[\p{P}\p{S}\p{Cf}\s]*$/u;

export function isAmbientAcknowledgement(text) {
  return PUNCT_ONLY.test(text) || ACK.test(text.replace(/[\p{P}\p{S}]+$/u, "").trim());
}

const nonChatPrefix = /^\s*(?:```|\{|\[\{|system:|tool:)/iu;
const claimSubjects = Object.freeze(["owner", "persona", "joint", "third-party"]);
const claimWorlds = Object.freeze(["real", "virtual", "dream", "creative"]);
// Formation compares a new turn with facts that may change. Common words
// already excluded by this module's recall stop list do not identify a slot;
// rarer topical words do. Only rank the offered slots — the model decides
// whether they coexist, change or retire. No new lexicon or model call.
function topicalTerms(text) {
  // 精简 ICU 会把整段汉字当成一个词。沿用召回的字组和停用词，避免要求整句连续匹配。
  if (!segmenter) {
    const input = folded(text).replace(/\p{Script=Han}+/gu, run => run.replace(commonWords, " "));
    return [...terms(input)];
  }
  const words = [];
  const seen = new Set();
  for (const piece of segmenter.segment(folded(text))) {
    if (!piece.isWordLike) continue;
    const word = piece.segment;
    if (seen.has(word) || stop.test(word)) continue;
    if (/^\p{Script=Han}$/u.test(word) || word.length >= 2) {
      seen.add(word);
      words.push(word);
    }
  }
  return words;
}
// One bounded, disposable tokenization memo in this process. It is not a
// persistent index: rows are still read and eligibility still comes from the
// ledger. Keys are memory IDs and the exact text must match before reuse.
const termMemo = new Map();
const TERM_MEMO_MAX = 16384;
const foldedMemo = new Map();
const FOLDED_MEMO_MAX = 16384;
function foldedText(row) {
  const id = row?.id;
  const text = row?.text;
  if (typeof id !== "string" || typeof text !== "string") return folded(text ?? "");
  const hit = foldedMemo.get(id);
  if (hit && hit.text === text) return hit.folded;
  const result = folded(text);
  if (foldedMemo.size >= FOLDED_MEMO_MAX) foldedMemo.delete(foldedMemo.keys().next().value);
  foldedMemo.set(id, { text, folded: result });
  return result;
}
function memoTerms(row) {
  const id = row?.id;
  if (typeof id !== "string" || id.length > 128 || typeof row.text !== "string") {
    return new Set(topicalTerms(row.text));
  }
  const hit = termMemo.get(id);
  if (hit && hit.text === row.text) {
    termMemo.delete(id);
    termMemo.set(id, hit);
    return hit.terms;
  }
  const terms = new Set(topicalTerms(row.text));
  if (termMemo.size >= TERM_MEMO_MAX) termMemo.delete(termMemo.keys().next().value);
  termMemo.set(id, { text: row.text, terms });
  return terms;
}
// IDF is computed over the facts actually offered this turn; no stored
// embeddings, synonym dictionary or extra model call is needed for this rank.
export function rankTargets(rows, query, recent = [], { limit = 10 } = {}) {
  const features = rows.map(memoTerms);
  const df = new Map();
  for (const set of features) {
    for (const term of set) df.set(term, (df.get(term) ?? 0) + 1);
  }
  const idf = term => Math.log(1 + rows.length / (df.get(term) ?? 0));
  const queryWeights = new Map();
  const recentWeights = new Map();
  const add = (map, text, weight) => {
    for (const term of topicalTerms(text)) map.set(term, Math.max(map.get(term) ?? 0, weight));
  };
  if (typeof query === "string") add(queryWeights, query, 1);
  for (const text of recent) if (typeof text === "string") add(recentWeights, text, 0.5);
  const ranked = rows.map((row, index) => {
    let score = 0;
    let topical = 0;
    for (const term of features[index]) {
      const weight = (queryWeights.get(term) ?? 0) + (recentWeights.get(term) ?? 0);
      if (!weight) continue;
      const value = weight * idf(term) * (term.length > 1 ? Math.min(term.length, 4) : 0.25);
      score += value;
      if (queryWeights.has(term)) topical++;
    }
    return { row, score, topical };
  }).filter(item => item.score > 0)
    .sort((left, right) =>
      right.score - left.score ||
      right.topical - left.topical ||
      (right.row.observedAt ?? right.row.createdAt) - (left.row.observedAt ?? left.row.createdAt) ||
      left.row.id.localeCompare(right.row.id));
  return ranked.slice(0, limit).map(item => item.row);
}
const recallViews = Object.freeze(["memory", "letters", "letter", "diary", "workspace", "notebook", "gallery", "artwork", "world", "self", "models", "chat"]);
const recallFields = {
  query: { type: "string", maxLength: 160 },
  period: { type: "string", enum: ["current", "history"] },
  subject: { type: "string", enum: claimSubjects, description: "千夏、千星、两人的共同经历，或第三方" },
  world: { type: "string", enum: claimWorlds, description: "现实、虚拟生活或游戏、梦境，或创作" },
  certainty: { type: "string", enum: ["stated", "uncertain"] },
  view: { type: "string", enum: recallViews, description: "生活资料类型：memory 记忆、letters 信匣、diary 日记、workspace 工作区、notebook 手记/愿望、gallery 相册画作、artwork 单件作品、world 当前生活与计划、self 自我认识、models 当前/历史模型、chat 聊天记录。" },
  id: { type: "string", maxLength: 160, description: "信件、作品、计划或手记的标识。" },
  ordinal: { type: "integer", minimum: 1, maximum: 4096, description: "信匣顺序或相册偏移。" },
  page: {
    anyOf: [{ type: "integer", minimum: 1, maximum: 999 }, { type: "string", enum: ["last"] }],
    description: "信件页码；只读结尾时传 last，直接读最后一页。",
  },
  offset: { type: "integer", minimum: 0, maximum: 4096 },
  limit: { type: "integer", minimum: 1, maximum: 50 },
  before: { type: "string", maxLength: 20, description: "翻页游标或日期。" },
};
export const recallSchema = { type: "object", required: [], additionalProperties: false, properties: recallFields };
export function recallQuery(args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  for (const [key, value] of Object.entries(args)) {
    if (key === "page" && value === "last") {
      if ((args.view !== "letter" && args.view !== "letters") || (args.ordinal === undefined && !args.id)) return null;
      continue;
    }
    const schema = Object.hasOwn(recallFields, key) && recallFields[key];
    const field = key === "page" ? schema.anyOf[0] : schema;
    if (!field) return null;
    if (value === undefined) continue;
    if (field.enum && !field.enum.includes(value)) return null;
    if (field.type === "string" && (typeof value !== "string" || value.length > field.maxLength)) return null;
    if (field.type === "integer" && (!Number.isSafeInteger(value) || value < field.minimum || value > field.maximum)) {
      return null;
    }
  }
  const { query, period, subject, world, certainty, view = "memory", id, ordinal, page, offset, limit, before } = args;
  if (view === "memory" && (typeof query !== "string" || !query.trim())) return null;
  if (id !== undefined && !id.trim()) return null;
  return {
    query: (query ?? "").trim(),
    criteria: { period, subject, world, certainty },
    view,
    id,
    ordinal,
    page,
    offset,
    limit,
    before,
  };
}
// 只停掉这一轮明确拒绝回忆旧事的分句，不收回千星长期生活权限。
// 仅拒绝具体「第N封信」属于信件局部限制，交给 letterTurnAccess，不升级成全局禁忆。
// (?<!要|需|想|用) 避免把「要不要翻信」「想不想看记忆」这类自主选择问句误判为拒绝。
export const noRecallText = /(?:今天|现在|这会儿|这轮|暂时|先)?(?:(?<!要|需)不要|(?<!用)不用|(?<!需)不需要|(?<!想)不想|别再|别|不必|不许|禁止|请勿)(?:再|去|帮我|给我)?(?:回忆|回想|提起?|翻阅|翻看?|回看?|翻|查|检索|查看|查找|搜索|读取|召回|引用|看|读|打开|拆开)(?:(?:一下|一?翻|一?查)?(?:我的|你的|我们(?:的)?|自己(?:的)?|(?:那|这|两|二|2)封|那些|这些|那个|这个|那|这)?(?:以前|之前|过往|过去|往事|旧事|旧有|旧账|旧?(?:记忆|历史|日记|信件?|对话|聊天(?:记录)?|记录)|这些|那些))|(?:今天|现在|这会儿|这轮|暂时|先)?(?:(?<!要|需)不要|(?<!用)不用|(?<!需)不需要|(?<!想)不想|别再|别|不必|不许|禁止|请勿)(?:把|将)?(?:(?:那|这|两|二|2)封)?(?:以前|之前|过往|过去|往事|旧事|旧账|记忆|历史|日记|信件?|旧信|聊天记录)(?:翻出来|拿出来|带进来|塞进来|发给|传给)|(?:不要|请勿)使用(?:我的)?记忆|(?:without|do not use|don't use) (?:memory|past (?:messages|chats))/iu;
export function isNoRecallTurn(text) {
  if (typeof text !== "string") return false;
  const stripped = text.normalize("NFKC").replace(quotePattern, " ");
  const clauses = stripped.split(/[，,。；;！!？?\n]+/u).map(part => part.trim()).filter(Boolean);
  return clauses.some(clause => {
    if (reportedClause.test(clause)) return false;
    const body = stripMetaPrefix(clause);
    if (!body || doubleNegClause.test(body)) return false;
    if (isScopedLetterNegation(body)) return false;
    return noRecallText.test(body);
  });
}

// Relevance ranks candidates only after structured provenance agrees with the query.
export function matchesClaim({ claim }, { subject, world, certainty } = {}) {
  if (!claim) return !subject && !world && certainty !== "uncertain";
  const subjectMatch = subject
    ? claim.subject === subject
    : ["owner", "joint", "persona"].includes(claim.subject);
  return subjectMatch &&
    claim.world === (world ?? "real") &&
    claim.certainty === (certainty ?? "stated");
}

const limitFor = value => (Number.isSafeInteger(value) ? Math.max(0, Math.min(12, value)) : 5);
const historyKind = kind => kind === "history" || kind === "event";

export function choose(rows, query, { rankedIds = [], limit = 5, now = Date.now(), ageWeightFor, revisionContext, explicitTopic = false } = {}) {
  const input = typeof query === "string" ? folded(query) : "";
  limit = limitFor(limit);
  if (!input || input.length > 4096 || !limit || nonChatPrefix.test(input) || isNoRecallTurn(query) ||
      (!explicitTopic && isAmbientAcknowledgement(input))) {
    return [];
  }
  const exact = rows.find(row => row.id === input);
  if (exact) return [exact];
  const overview = isOverview(input);
  const semantic = new Map(
    !overview && Array.isArray(rankedIds) ? rankedIds.slice(0, 20).map((rankedId, index) => [rankedId, index]) : [],
  );
  const kinds = new Set(
    overview
      ? ["history"]
      : Object.entries(cues).filter(([, pattern]) => pattern.test(input)).map(([name]) => name),
  );
  // Strip question framing before making n-grams so e.g. “发生了” supplies no topical evidence.
  const { topic, framed } = recallTopic(input);
  const historyFloor = (framed || explicitTopic) && /^\p{Script=Han}{2}$/u.test(topic) ? 1 : 3;
  const tokens = overview ? [] : terms(topic);
  const named = explicitTopic && revisionContext ? topicalTerms(topic).filter(word => word.length >= 2) : [];
  const preference = kinds.has("preference") ? namedPreference(topic) : [];
  const scored = [];
  for (const row of rows) {
    const kind = historyKind(row.kind) ? "history" : row.kind;
    const prior = revisionContext?.(row);
    const words = prior ? foldedText(row) + " " + foldedText(prior) : foldedText(row);
    const direct = kinds.has(kind);
    if (kind === "preference" && preference.length && !preference.some(word => words.includes(word))) continue;
    let lexical = 0;
    for (const term of tokens) {
      if (words.includes(term)) {
        lexical += term.length > 2 ? 3 : 1;
        if (lexical >= 16) break;
      }
    }
    if (prior && lexical < historyFloor && named.some(word => foldedText(prior).includes(word))) {
      lexical = historyFloor;
    }
    const scoreByMeaning = semantic.has(row.id) && row.kind !== "identity" ? Math.max(2, 9 - semantic.get(row.id)) : 0;
    if (!lexical && !direct && !scoreByMeaning) continue;
    // Identity/relationship are durable but not a blanket system preamble.
    if (kind === "identity" && !direct && lexical < 3) continue;
    if (kind === "relationship" && !direct && !scoreByMeaning && lexical < 3) continue;
    if (kind === "history" && !overview && !scoreByMeaning && lexical < historyFloor) continue;
    const ageDays = Math.max(0, (now - (row.observedAt ?? row.createdAt ?? now)) / 86400000);
    // A trusted local policy can replace the old decay floor, but cannot
    // override lexical/semantic eligibility, opt-out or the result budget.
    let ageWeight;
    if (typeof ageWeightFor === "function") {
      ageWeight = ageWeightFor(row, { lexical, direct, scoreByMeaning, ageDays });
    } else if (kind === "identity" || kind === "relationship") {
      ageWeight = 1;
    } else {
      const decayDays = kind === "state" ? 7 : kind === "history" ? 365 : 120;
      ageWeight = Math.max(0.4, 0.5 ** (ageDays / decayDays));
    }
    if (!Number.isFinite(ageWeight) || ageWeight <= 0) continue;
    const score = (lexical * 2 + scoreByMeaning + (direct ? 8 : 0)) * ageWeight;
    scored.push({ row, score, direct, lexical, scoreByMeaning });
  }
  scored.sort((left, right) =>
    right.score - left.score ||
    (right.row.observedAt ?? right.row.createdAt) - (left.row.observedAt ?? left.row.createdAt) ||
    left.row.line - right.row.line ||
    left.row.id.localeCompare(right.row.id));
  const seen = new Set();
  const out = [];
  let generic = 0;
  for (const { row, direct, lexical, scoreByMeaning } of scored) {
    const key = foldedText(row);
    if (seen.has(key)) continue;
    // A broad question such as "我是谁" must not dump every unconnected note.
    if (direct && !lexical && !scoreByMeaning && generic++ >= 2) continue;
    seen.add(key);
    out.push(row);
    if (out.length >= limit) break;
  }
  return out;
}
