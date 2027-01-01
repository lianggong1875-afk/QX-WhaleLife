#!/usr/bin/env node
/** Old DSH World QQ history → local, read-only-source migration archive.
 * This is an evidence archive, not a second long-term memory. No model or OneBot
 * network calls are made here; the target is always an explicit local path. */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash, randomUUID} from 'node:crypto';
import {zstdDecompressSync, zstdCompressSync} from 'node:zlib';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';

const ZSTD_MAGIC = 0xfd2fb528;
const sha256 = b => createHash('sha256').update(b).digest('hex');
const uid = value => sha256(JSON.stringify(value)).slice(0, 32);
const now = () => new Date().toISOString();
const HEADER = /^【(?:消息来源 \{.*\}|[^【】\n]*，chatId [^【】\n]+)】$/u;

function zstdFrameEnd(buffer, start) {
  if (start+4>buffer.length)throw Error('truncated zstd frame');
  const magic = buffer.readUInt32LE(start);
  if ((magic&0xfffffff0) === 0x184d2a50) {if (start+8>buffer.length)throw Error('truncated skippable frame'); return start+8+buffer.readUInt32LE(start+4);}
  if (magic !== ZSTD_MAGIC)throw Error('invalid zstd magic at '+start);
  let p = start+4; if (p >= buffer.length)throw Error('truncated header'); const d = buffer[p++], f = d>>>6, single = (d>>>5)&1, check = (d>>>2)&1, dict = d&3;
  if (!single) {if (p >= buffer.length)throw Error('truncated window'); p++;}
  p += [0, 1, 2, 4][dict]+[single ? 1 : 0, 2, 4, 8][f]; if (p>buffer.length)throw Error('truncated fields');
  for (let blocks = 0; blocks<1_000_000; blocks++) {
    if (p+3>buffer.length)throw Error('truncated block header'); const h = buffer[p]|buffer[p+1]<<8|buffer[p+2]<<16; p += 3; const last = h&1, type = (h>>>1)&3, size = h>>>3;
    if (type === 3)throw Error('reserved zstd block'); p += type === 1 ? 1 : size; if (p>buffer.length)throw Error('truncated block');
    if (last)break; if (blocks === 999_999)throw Error('too many blocks');
  }
  if (check)p += 4; if (p>buffer.length)throw Error('truncated checksum'); return p;
}

export function readZstdLines(file) {
  const input = fs.readFileSync(file), lines = []; let p = 0, carry = Buffer.alloc(0), frames = 0;
  while (p<input.length) {
    const end = zstdFrameEnd(input, p), magic = input.readUInt32LE(p); frames++;
    const out = magic === ZSTD_MAGIC ? zstdDecompressSync(input.subarray(p, end)) : Buffer.alloc(0); p = end;
    const joined = carry.length ? Buffer.concat([carry, out]) : out; let from = 0;
    for (let i = 0; i<joined.length; i++)if (joined[i] === 10) {lines.push(joined.subarray(from, i).toString('utf8').replace(/\r$/, '') ); from = i+1;}
    carry = Buffer.from(joined.subarray(from));
  }
  if (carry.length)lines.push(carry.toString('utf8').replace(/\r$/, '')); return {lines: lines.filter(Boolean), frames, bytes: input.length, sha256: sha256(input)};
}

function listSessionFiles(sessionsRoot) {
  const out = []; if (!fs.existsSync(sessionsRoot))return out;
  for (const entry of fs.readdirSync(sessionsRoot, {recursive: true, withFileTypes: true})) {
    if (entry.isFile() && entry.name === 'session.v4.jsonl.zstd')out.push(path.join(entry.parentPath ?? entry.path, entry.name));
  }
  return out.sort();
}

function textBlocks(content) {
  if (typeof content === 'string')return content;
  if (!Array.isArray(content))return '';
  return content.filter(x => x?.type === 'text' && typeof x.text === 'string').map(x => x.text).join('\n');
}
function cleanMainText(text) {
  const nl = text.indexOf('\n'); if (nl<0)return text;
  return HEADER.test(text.slice(0, nl)) ? text.slice(nl+1) : text;
}
function parseQuotes(text) {
  const quotes = [];
  const pattern = /【引用 (\{[^\n]+\})】\n?((?:> [^\n]*\n?)*)/gu;
  for (const [, rawHeader, rawSnapshot] of text.matchAll(pattern)) {
    let header;
    try {
      header = JSON.parse(rawHeader);
    } catch {
      // A malformed header is not authority for a message ID; keep its quoted text.
      header = null;
    }
    quotes.push({
      refId: header?.id ?? null, refType: header?.type ?? null,
      refSpeakerId: header?.speakerId ?? null, refSpeakerName: header?.speakerName ?? null,
      snapshot: rawSnapshot.replace(/^> /gmu, '').replace(/\n$/u, ''),
    });
  }
  return quotes;
}
function eventTurn(event, active) {return Number.isSafeInteger(event.data?.turn) ? event.data.turn : active;}
function normalizeAttachmentId(id) {return typeof id === 'string' ? id.replace(/^sha256:/u, '') : null;}
function extractImages(content) {
  if (!Array.isArray(content))return []; return content.filter(x => x?.type === 'image' && x.attachment).map(x => ({...x.attachment}));
}
function parseCallArgs(raw) {try {return typeof raw === 'string' ? JSON.parse(raw) : raw ?? {};} catch {return {};}}
function readAttachment(sourcePath) {
  try {
    const stat = fs.statSync(sourcePath);
    if (!stat.isFile()) return null;
    return { bytes: stat.size, actual: sha256(fs.readFileSync(sourcePath)) };
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw Object.assign(new Error(`旧 QQ 附件无法读取（${error.code ?? '未知错误'}）`), { code: error.code });
  }
}
function attachmentRow(dataRoot, info, direction) {
  const hex = normalizeAttachmentId(info.attachmentId ?? info.sha256 ?? info.id);
  if (!hex || !/^[0-9a-f]{64}$/iu.test(hex)) return null;
  const sourcePath = info.sourcePath ?? path.join(dataRoot, 'attachments', 'v1', 'objects', hex.slice(0, 2), hex);
  const file = readAttachment(sourcePath);
  return {
    sha256: hex.toLowerCase(), direction, path: sourcePath, bytes: file?.bytes || Number(info.bytes) || 0,
    expectedBytes: Number(info.bytes) || null, mediaType: info.mediaType ?? null, width: info.width ?? null,
    height: info.height ?? null, status: file?.actual === hex.toLowerCase() ? 'present' : 'missing',
    actualSha256: file?.actual ?? null,
  };
}
function outboundRow(dataRoot, image, direction, to) {
  const room = path.join(dataRoot, 'worlds', 'default', 'room');
  const stems = path.isAbsolute(image) ? [image] : [
    path.join(room, image), path.join(room, '表情', image), path.join(dataRoot, 'room', image),
    path.join(path.dirname(dataRoot), 'room', image),
  ];
  // The legacy image tool accepted a stem such as 表情/开心 and selected its image extension.
  let sourcePath = stems[0];
  let file = null;
  for (const candidate of stems.flatMap(stem => ['', '.png', '.gif', '.jpg', '.jpeg', '.webp'].map(ext => stem + ext))) {
    file = readAttachment(candidate);
    if (file) {
      sourcePath = candidate;
      break;
    }
  }
  return {
    sha256: file?.actual ?? uid(['missing-outbound', sourcePath]), direction, path: sourcePath,
    bytes: file?.bytes ?? 0, expectedBytes: null, mediaType: path.extname(sourcePath).slice(1).toLowerCase() || null,
    width: null, height: null, status: file ? 'present' : 'missing', actualSha256: file?.actual ?? null,
    legacyTarget: to ?? null,
  };
}

function analyzeSession(file, dataRoot) {
  const {lines, frames, bytes, sha256:compressedSha} = readZstdLines(file); let header = null, sessionId = null, events = 0;
  const incoming = [], generic = [], replaceRanges = [], turns = new Map(), calls = new Map(), outImages = [], recalls = new Map(); let activeTurn = null, lastEventTime = null;
  for (const line of lines) {
    let event; try {event = JSON.parse(line);} catch {throw Error('invalid JSON in '+path.basename(path.dirname(file)));}
    if (event.type === 'session') {header = event; sessionId = event.id ?? path.basename(path.dirname(file)); continue;}
    if (!Number.isSafeInteger(event.seq))continue; events++; if (typeof event.time === 'string' || typeof event.time === 'number')lastEventTime = event.time;
    const data = event.data ?? {}, op = event.surfaceOp;
    if (event.type === 'user/message' && data.source?.kind === 'dsh-rewind' && op && typeof op === 'object' && op.op === 'replace' && Number.isSafeInteger(op.startSeq) && Number.isSafeInteger(op.endSeq))replaceRanges.push({startSeq: op.startSeq, endSeq: op.endSeq, eventSeq: event.seq});
    const turn = eventTurn(event, activeTurn);
    if (event.type === 'turn/start') {activeTurn = data.turn; if (Number.isSafeInteger(activeTurn))turns.set(activeTurn, {startSeq: event.seq, lastText: null, lastSeq: null, lastTime: null, reason: null, endSeq: null}); continue;}
    if ((event.type === 'user/message' || event.type === 'dsh-world-channel-context') && data.source?.kind === 'dsh-world-channel-context') {
      if (data.source?.form === 'recall' && data.source?.forMessageId) {const key = data.source.forMessageId; if (!recalls.has(key))recalls.set(key, []); recalls.get(key).push(...extractImages(data.content));}
    }
    if (event.type === 'user/message') {
      const sourceKind = data.source?.kind ?? 'user', identity = data.source?.identity;
      if (sourceKind === 'dsh-world-channel-context') {
        // Already collected above.
      } else if (sourceKind === 'user' && identity?.channel === 'qq') {
        const fullText = textBlocks(data.content), text = cleanMainText(fullText), quotes = parseQuotes(text);
        incoming.push({seq: event.seq, eventTime: event.time, occurredAt: normalizeTime(event.time), dshMessageId: data.id ?? null, sessionId,
          identity: {...identity}, text, fullText, platformMessageId: identity.platformMessageId == null ? null : String(identity.platformMessageId), sentAt: data.source?.sentAt ?? identity.sentAt ?? null,
          turn, quotes, turnId: Number.isSafeInteger(turn) ? sessionId+':'+turn : null, status: 'delivered', branchStatus: 'active_branch', replayed: false});
      } else if (sourceKind === 'user') {
        generic.push({seq: event.seq, eventTime: event.time, occurredAt: normalizeTime(event.time), dshMessageId: data.id ?? null, text: cleanMainText(textBlocks(data.content)), turn, sourceKind});
      }
    } else if (event.type === 'assistant/message') {
      const text = textBlocks(data.message?.content); if (Number.isSafeInteger(turn) && text.trim()) {if (!turns.has(turn))turns.set(turn, {startSeq: event.seq, reason: null}); const t = turns.get(turn); t.lastText = text; t.lastSeq = event.seq; t.lastTime = event.time; t.lastOccurredAt = normalizeTime(event.time);}
    } else if (event.type === 'turn/end') {
      const t = turns.get(data.turn); if (t) {t.reason = data.reason?.kind ?? null; t.endSeq = event.seq; t.endOccurredAt = normalizeTime(event.time);}
    } else if (event.type === 'tool/call') {
      const name = data.name ?? data.call?.name ?? ''; if (name === 'qq_send_image') {const args = parseCallArgs(data.arguments ?? data.call?.arguments); calls.set(data.callId ?? data.call?.id ?? data.id, {seq: event.seq, turn, image: args.image, to: args.to ?? null, status: 'unconfirmed'});}
    } else if (event.type === 'tool/result') {
      const callId = data.message?.toolCallId ?? data.toolCallId ?? data.callId, call = calls.get(callId); if (call) {const text = textBlocks(data.message?.content ?? data.content); if (/已发到/u.test(text) && call.image)call.status = 'legacy_claimed_sent'; else if (/没发出去|不知道发给谁/u.test(text))call.status = 'failed'; call.resultSeq = event.seq; call.resultText = text.slice(0, 500);}
    }
  }
  if (!sessionId)sessionId = path.basename(path.dirname(file));
  for (const message of incoming) {
    for (const range of replaceRanges)if (message.seq >= range.startSeq && message.seq <= range.endSeq) {message.status = 'rewound'; message.branchStatus = 'rewound'; message.supersededBy = range.eventSeq; break;}
    if (recalls.has(message.dshMessageId))message.images = recalls.get(message.dshMessageId);
  }
  const rewound = incoming.filter(m => m.status === 'rewound');
  for (const copy of generic) {
    if (!copy.text.trim())continue; let covering = replaceRanges.find(r => copy.seq >= r.startSeq && copy.seq <= r.endSeq);
    if (covering) {copy.branchStatus = 'rewound'; continue;}
    const matches = rewound.filter(m => m.text === copy.text && m.seq<copy.seq).sort((a, b) => b.seq-a.seq);
    if (matches.length) {const original = matches[0]; original.status = 'delivered'; original.branchStatus = 'active_branch'; original.replayed = true; original.activeSeq = copy.seq; original.activeTurn = copy.turn; original.activeTurnId = Number.isSafeInteger(copy.turn) ? sessionId+':'+copy.turn : original.turnId; original.occurredAt = copy.occurredAt; original.eventTime = copy.eventTime; original.replayedDshMessageId = copy.dshMessageId; original.replayEvidenceSeqs = [...(original.replayEvidenceSeqs ?? []), copy.seq];}
  }
  const messages = [];
  for (const m of incoming) {
    const id = m.identity;
    messages.push({uid: 'in:'+[id.accountId, id.conversationType ?? 'private', id.conversationId, m.platformMessageId].join(':'), role: 'user', direction: 'inbound', originKind: 'qq-user',
      channel: 'qq', accountId: id.accountId, conversationType: id.conversationType ?? 'private', conversationId: id.conversationId, speakerId: id.speakerId, speakerName: id.speakerName ?? null, conversationName: id.conversationName ?? null,
      text: m.text, platformMessageId: m.platformMessageId, sentAt: normalizeTime(m.sentAt), occurredAt: m.occurredAt, dshMessageId: m.dshMessageId, sessionId, sourceSeq: m.seq, activeSeq: m.activeSeq ?? m.seq, turnId: m.activeTurnId ?? m.turnId,
      status: m.status, branchStatus: m.branchStatus, replayed: m.replayed === true, supersededBy: m.supersededBy ?? null, quoteJson: m.quotes.length ? JSON.stringify(m.quotes) : null, deliveryStatus: m.status === 'rewound' ? 'rewound_superseded' : 'old_dsh_delivered', attachments: m.images ?? []});
  }
  const turnConversation = new Map(messages.filter(m => m.originKind === 'qq-user' && m.turnId).map(m => [m.turnId, m]));
  const qqTurns = new Set(turnConversation.keys());
  for (const [turn, t] of turns) {
    const turnId = sessionId+':'+turn;
    const overwritten = t.lastSeq != null && replaceRanges.some(r => t.lastSeq >= r.startSeq && t.lastSeq <= r.endSeq);
    if (qqTurns.has(turnId) && t.reason === 'completed' && !overwritten && typeof t.lastText === 'string' && t.lastText.trim()) {
      const q = turnConversation.get(turnId);
      messages.push({uid: 'reply:'+sessionId+':'+turn, role: 'assistant', direction: 'outbound', originKind: 'old-dsh-final-candidate', channel: 'qq', accountId: q.accountId, conversationType: q.conversationType, conversationId: q.conversationId, speakerId: null, speakerName: null, conversationName: q.conversationName ?? null,
        text: t.lastText, platformMessageId: null, sentAt: null, occurredAt: t.lastOccurredAt ?? normalizeTime(lastEventTime), dshMessageId: null, sessionId, sourceSeq: t.lastSeq, activeSeq: t.lastSeq, turnId: sessionId+':'+turn, status: 'candidate', branchStatus: 'generated', replayed: false, supersededBy: null, quoteJson: null, deliveryStatus: 'legacy_generated_candidate_unconfirmed', attachments: []});
    }
  }
  for (const [callId, call] of calls) {
    if (!call.image)continue;
    messages.push({uid: 'legacy-image:'+sessionId+':'+callId, role: 'assistant', direction: 'outbound', originKind: 'legacy-qq_send_image', channel: 'qq', accountId: null, conversationType: null, conversationId: null, speakerId: null, speakerName: null, conversationName: null,
      text: '[旧工具发出的图片]', platformMessageId: null, sentAt: null, occurredAt: null, dshMessageId: null, sessionId, sourceSeq: call.seq, activeSeq: call.seq, turnId: Number.isSafeInteger(call.turn) ? sessionId+':'+call.turn : null, status: call.status, branchStatus: 'legacy-tool', replayed: false, supersededBy: null, quoteJson: JSON.stringify({toolCallId: callId, target: call.to, result: call.resultText}), deliveryStatus: call.status, attachments: [], legacyImage: call.image, legacyTo: call.to});
  }
  return {sessionId, frames, compressedBytes: bytes, compressedSha, events, messages, replaceRanges, _dataRoot: dataRoot, _turns: [...turns.entries()], stats: {incoming: incoming.length, private: incoming.filter(m => m.identity.conversationType === 'private').length, group: incoming.filter(m => m.identity.conversationType === 'group').length, rewoundOriginal: rewound.length, activeReplayed: incoming.filter(m => m.replayed).length, genericCopies: generic.length, completedCandidates: messages.filter(m => m.originKind === 'old-dsh-final-candidate').length, legacyImages: calls.size, legacyClaimed: [...calls.values()].filter(c => c.status === 'legacy_claimed_sent').length}};
}

function normalizeTime(value) {if (value == null)return null; if (typeof value === 'number' || /^\d+(?:\.\d+)?$/u.test(String(value))) {const n = Number(value); return new Date(n<10_000_000_000 ? n*1000 : n).toISOString();}const d = new Date(String(value)); return Number.isNaN(d.getTime()) ? null : d.toISOString();}

function scanAll({dataRoot, sessionsRoot} = {}) {
  if (!dataRoot)throw Error('--data-root is required'); dataRoot = path.resolve(dataRoot); sessionsRoot = path.resolve(sessionsRoot ?? path.join(dataRoot, 'sessions'));
  const files = listSessionFiles(sessionsRoot), sessions = [], skipped = {files: 0, events: 0}; let sessionRoot = null;
  for (const file of files) {
    // Fast reject non-QQ session logs only after opening the frame stream.
    // A QQ marker can occur in any turn, so no filename heuristic is used.
    const a = analyzeSession(file, dataRoot); skipped.files++; skipped.events += a.events;
    if (a.stats.incoming || a.stats.completedCandidates || a.stats.legacyImages) {a.relPath = path.relative(sessionsRoot, file); sessions.push(a);} else {/* no QQ */ }
  }
  return {dataRoot, sessionsRoot, filesSeen: files.length, sessions};
}

function aggregate(sessions, owner) {
  const all = sessions.flatMap(s => s.messages), incoming = all.filter(m => m.originKind === 'qq-user'), privateSpeakers = new Map();
  for (const m of incoming)if (m.conversationType === 'private')privateSpeakers.set(m.speakerId, (privateSpeakers.get(m.speakerId) ?? 0)+1);
  if (!owner) {const top = [...privateSpeakers].sort((a, b) => b[1]-a[1]); if (top.length === 1 || top[0]?.[1]>(top[1]?.[1] ?? 0))owner = top[0]?.[0]?.replace(/^qq:/u, '') ?? null;}
  owner = owner == null ? null : String(owner).replace(/^qq:/u, '');
  const platformSeen = new Map(), content = new Map(), media = new Map(), missing = []; let dupPlatform = 0, emptyText = 0, privateCount = 0, groupCount = 0, activeCount = 0;
  for (const s of sessions)for (const m of s.messages) {
    if (m.originKind === 'qq-user' && Array.isArray(m.attachments) && m.attachments.length && !m.imageRows) {
      m.imageRows = []; for (const info of m.attachments) {const row = attachmentRow(s._dataRoot, info, 'inbound'); if (row) {m.imageRows.push(row); if (!media.has(row.sha256))media.set(row.sha256, row);}}
    } else if (m.originKind === 'legacy-qq_send_image' && !m.imageRows) {
      const row = outboundRow(s._dataRoot, m.legacyImage, 'outbound', m.legacyTo); m.imageRows = [row]; if (!media.has(row.sha256))media.set(row.sha256, row);
    }
    for (const row of m.imageRows ?? [])if (row.status === 'missing')missing.push({id: row.sha256, kind: row.direction});
  }
  for (const s of sessions)for (const m of s.messages)if (m.originKind === 'qq-user') {
    const pid = m.platformMessageId; if (platformSeen.has(pid))dupPlatform++; else platformSeen.set(pid, m.uid);
    if (!m.text || !m.text.trim())emptyText++; if (m.branchStatus === 'rewound' && !m.replayed)continue;
    if (m.conversationType === 'private' && owner && m.speakerId === 'qq:'+owner)privateCount++; else if (m.conversationType === 'private') {} else if (m.conversationType === 'group')groupCount++;
    if (!m.text || !m.text.trim())continue; activeCount++; content.set(m.text, (content.get(m.text) ?? 0)+1);
  }
  const attRefs = all.filter(m => m.originKind === 'qq-user').reduce((n, m) => n+(m.attachments ?? []).length, 0);
  const dupContents = [...content].filter(([, n]) => n>1).map(([text, n]) => ({count: n, excess: n-1, hash: uid(['text', text])})); // never emit plaintext in report
  const replies = all.filter(m => m.originKind === 'old-dsh-final-candidate'), out = all.filter(m => m.originKind === 'legacy-qq_send_image');
  const rawOwnerPrivate = incoming.filter(m => m.conversationType === 'private' && m.speakerId === 'qq:'+owner).length;
  return {owner, ownerPrivateIncoming: privateCount, rawOwnerPrivateIncoming: rawOwnerPrivate, validIncomingTotal: activeCount, groupIncoming: groupCount, rawGroupIncoming: incoming.filter(m => m.conversationType === 'group').length, otherPrivate: incoming.filter(m => m.conversationType === 'private' && m.speakerId !== 'qq:'+owner).length,
    incomingTotal: incoming.length, emptyText, duplicatePlatformIds: dupPlatform, uniquePlatformIds: platformSeen.size, duplicateContentGroups: dupContents.length, duplicateContentExtra: dupContents.reduce((n, x) => n+x.excess, 0),
    rewoundOriginal: sessions.reduce((n, s) => n+s.stats.rewoundOriginal, 0), activeReplayed: sessions.reduce((n, s) => n+s.stats.activeReplayed, 0),
    finalReplyCandidates: replies.length, legacyImageCalls: out.length, legacyClaimed: out.filter(m => m.status === 'legacy_claimed_sent').length, legacyFailed: out.filter(m => m.status === 'failed' || m.status === 'unconfirmed').length,
    attachmentRefs: attRefs, attachmentLinks: attRefs+out.length, uniqueAttachments: media.size, mediaBytes: [...media.values()].reduce((n, r) => n+r.bytes, 0), missingAttachments: missing.length, missingUnique: new Set(missing.map(x => x.id)).size,
    mediaSummary: {inboundPresent: [...media.values()].filter(r => r.direction === 'inbound' && r.status === 'present').length, inboundMissing: [...media.values()].filter(r => r.direction === 'inbound' && r.status === 'missing').length, outboundPresent: [...media.values()].filter(r => r.direction === 'outbound' && r.status === 'present').length, outboundMissing: [...media.values()].filter(r => r.direction === 'outbound' && r.status === 'missing').length},
    textBytes: all.filter(m => ['qq-user', 'old-dsh-final-candidate'].includes(m.originKind) && !(m.branchStatus === 'rewound' && !m.replayed)).reduce((n, m) => n+Buffer.byteLength(m.text ?? ''), 0), media, missing};
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sources(session_id TEXT PRIMARY KEY,path_rel TEXT NOT NULL,compressed_bytes INTEGER NOT NULL,compressed_sha256 TEXT NOT NULL,frame_count INTEGER NOT NULL,events INTEGER NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS messages(
 uid TEXT PRIMARY KEY,role TEXT NOT NULL,direction TEXT NOT NULL,origin_kind TEXT NOT NULL,channel TEXT NOT NULL,
 account_id TEXT,conversation_type TEXT,conversation_id TEXT,speaker_id TEXT,speaker_name TEXT,conversation_name TEXT,
 text TEXT NOT NULL DEFAULT '',platform_message_id TEXT,sent_at TEXT,occurred_at TEXT,dsh_message_id TEXT,session_id TEXT NOT NULL,
 source_seq INTEGER,active_seq INTEGER,turn_id TEXT,status TEXT NOT NULL,branch_status TEXT NOT NULL,replayed INTEGER NOT NULL DEFAULT 0,
 superseded_by INTEGER,quote_json TEXT,delivery_status TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS msg_conversation ON messages(conversation_type,conversation_id,occurred_at);
CREATE INDEX IF NOT EXISTS msg_session ON messages(session_id);
CREATE INDEX IF NOT EXISTS msg_speaker ON messages(speaker_id,occurred_at);
CREATE INDEX IF NOT EXISTS msg_platform ON messages(channel,platform_message_id);
CREATE TABLE IF NOT EXISTS attachments(
 sha256 TEXT PRIMARY KEY,direction TEXT NOT NULL,source_path TEXT NOT NULL,bytes INTEGER NOT NULL,media_type TEXT,status TEXT NOT NULL,actual_sha256 TEXT,verified_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS message_attachments(message_uid TEXT NOT NULL REFERENCES messages(uid) ON DELETE CASCADE,sha256 TEXT NOT NULL REFERENCES attachments(sha256),position INTEGER NOT NULL,PRIMARY KEY(message_uid,sha256,position));
CREATE TABLE IF NOT EXISTS sync_audit(id INTEGER PRIMARY KEY AUTOINCREMENT,at TEXT NOT NULL,action TEXT NOT NULL,changed_sessions INTEGER NOT NULL,messages_affected INTEGER NOT NULL,detail TEXT);
`;

function connect(file, readonly = false) {const db = new DatabaseSync(file, {readOnly: readonly}); db.exec('PRAGMA foreign_keys=ON'); return db;}
function getMeta(db, key) {return db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value ?? null;}
function setMeta(db, key, value) {db.prepare('INSERT INTO meta VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));}
const messageParams = [
 'uid', 'role', 'direction', 'origin_kind', 'channel', 'account_id', 'conversation_type', 'conversation_id', 'speaker_id', 'speaker_name', 'conversation_name', 'text', 'platform_message_id', 'sent_at', 'occurred_at', 'dsh_message_id', 'session_id', 'source_seq', 'active_seq', 'turn_id', 'status', 'branch_status', 'replayed', 'superseded_by', 'quote_json', 'delivery_status', 'updated_at'];
const insertSql = `INSERT OR REPLACE INTO messages(${messageParams.join(',')}) VALUES (${messageParams.map(x => '$'+x).join(',')})`;

function writeSession(db, session, at) {
  const existing = db.prepare('SELECT uid FROM messages WHERE session_id=?').all(session.sessionId).map(x => x.uid);
  const delLinks = db.prepare('DELETE FROM message_attachments WHERE message_uid=?');
  for (const uidValue of existing)delLinks.run(uidValue);
  db.prepare('DELETE FROM messages WHERE session_id=?').run(session.sessionId);
  const insertMsg = db.prepare(insertSql), insertAtt = db.prepare(`INSERT INTO attachments(sha256,direction,source_path,bytes,media_type,status,actual_sha256,verified_at) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(sha256) DO UPDATE SET source_path=CASE WHEN attachments.status='missing' THEN excluded.source_path ELSE attachments.source_path END,bytes=excluded.bytes,media_type=excluded.media_type,status=CASE WHEN attachments.status='present' THEN 'present' ELSE excluded.status END,actual_sha256=excluded.actual_sha256,verified_at=excluded.verified_at`);
  const insertLink = db.prepare('INSERT OR REPLACE INTO message_attachments(message_uid,sha256,position) VALUES (?,?,?)');
  for (const m of session.messages) {
    insertMsg.run({uid: m.uid, role: m.role, direction: m.direction, origin_kind: m.originKind, channel: m.channel, account_id: m.accountId ?? null, conversation_type: m.conversationType ?? null, conversation_id: m.conversationId ?? null, speaker_id: m.speakerId ?? null, speaker_name: m.speakerName ?? null, conversation_name: m.conversationName ?? null, text: m.text ?? '', platform_message_id: m.platformMessageId ?? null, sent_at: m.sentAt ?? null, occurred_at: m.occurredAt ?? null, dsh_message_id: m.dshMessageId ?? null, session_id: m.sessionId, source_seq: m.sourceSeq ?? null, active_seq: m.activeSeq ?? null, turn_id: m.turnId ?? null, status: m.status, branch_status: m.branchStatus, replayed: m.replayed ? 1 : 0, superseded_by: m.supersededBy ?? null, quote_json: m.quoteJson ?? null, delivery_status: m.deliveryStatus, updated_at: at});
    for (const [i, row] of (m.imageRows ?? []).entries()) {
      insertAtt.run(row.sha256, row.direction, row.path, row.bytes, row.mediaType, row.status, row.actualSha256, at);
      insertLink.run(m.uid, row.sha256, i);
    }
  }
  db.prepare(`INSERT INTO sources(session_id,path_rel,compressed_bytes,compressed_sha256,frame_count,events,updated_at) VALUES (?,?,?,?,?,?,?)
   ON CONFLICT(session_id) DO UPDATE SET path_rel=excluded.path_rel,compressed_bytes=excluded.compressed_bytes,compressed_sha256=excluded.compressed_sha256,frame_count=excluded.frame_count,events=excluded.events,updated_at=excluded.updated_at`).run(session.sessionId, session.relPath, session.compressedBytes, session.compressedSha, session.frames, session.events, at);
  return session.messages.length;
}

export function preflight({dataRoot, sessionsRoot, owner} = {}) {
  const scan = scanAll({dataRoot, sessionsRoot}); const agg = aggregate(scan.sessions, owner); const {media, ...report} = agg;
  return {...report, filesScanned: scan.filesSeen, qqSessions: scan.sessions.length, rawEvents: scan.sessions.reduce((n, s) => n+s.events, 0), frames: scan.sessions.reduce((n, s) => n+s.frames, 0),
    compressedBytes: scan.sessions.reduce((n, s) => n+s.compressedBytes, 0), estimatedPayloadBytes: agg.textBytes+agg.mediaBytes, estimatedReserveBytes: Math.max(agg.textBytes+agg.mediaBytes+1024*1024, 70*1024*1024),
    sessions: scan.sessions.map(s => ({id: s.sessionId, frames: s.frames, events: s.events, ...s.stats})), reportAt: now()};
}

function assertArchivePath(out) {if (!out)throw Error('--out is required (an explicit local archive path)'); const resolved = path.resolve(out); if (/\.(?:zstd|sqlite-wal|sqlite-shm)$/iu.test(resolved))throw Error('invalid archive path'); return resolved;}

export function importArchive({dataRoot, sessionsRoot, out, owner} = {}) {
  const target = assertArchivePath(out); if (fs.existsSync(target))throw Error('archive exists; use incremental or choose a new --out');
  const scan = scanAll({dataRoot, sessionsRoot}); const agg = aggregate(scan.sessions, owner); const at = now(), tmp = target+'.tmp-'+randomUUID();
  fs.mkdirSync(path.dirname(target), {recursive: true});
  let count = 0;
  try {
    const db = connect(tmp);
    try {
      db.exec(SCHEMA);
      db.exec('BEGIN IMMEDIATE');
      for (const session of scan.sessions) {
        aggregate([session], agg.owner);
        count += writeSession(db, session, at);
      }
      setMeta(db, 'schema_version', '1');
      setMeta(db, 'created_at', at);
      setMeta(db, 'updated_at', at);
      setMeta(db, 'owner', agg.owner ?? '');
      setMeta(db, 'source_format', 'DSH v4 raw session + attachments');
      db.prepare('INSERT INTO sync_audit(at,action,changed_sessions,messages_affected,detail) VALUES (?,?,?,?,?)')
        .run(at, 'import', scan.sessions.length, count,
          JSON.stringify({ incoming: agg.incomingTotal, media: agg.missingAttachments }));
      db.exec('COMMIT');
    } finally {
      // Close rolls back an unfinished transaction and releases its journal before cleanup.
      db.close();
    }
    fs.renameSync(tmp, target);
  } catch (error) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      console.warn('[legacy-qq-import] staged archive cleanup failed');
    }
    throw error;
  }
  const {media, ...safe} = agg; return {ok: true, out: target, ...safe, changedSessions: scan.sessions.length, messagesAffected: count, reportAt: at};
}

export function incrementalSync({dataRoot, sessionsRoot, out, owner} = {}) {
  const target = assertArchivePath(out); if (!fs.existsSync(target))throw Error('archive not found; run import first');
  dataRoot = path.resolve(dataRoot); sessionsRoot = path.resolve(sessionsRoot ?? path.join(dataRoot, 'sessions'));
  const allFiles = listSessionFiles(sessionsRoot);
  const db = connect(target);
  try {
    db.exec('BEGIN IMMEDIATE');
    const known = new Set(db.prepare('SELECT compressed_sha256 FROM sources').all().map(row => row.compressed_sha256));
    const sessions = [];
    let unchanged = 0, newFiles = 0, affected = 0;
    const at = now();
    for (const file of allFiles) {
      const rel = path.relative(sessionsRoot, file);
      if (known.has(sha256(fs.readFileSync(file)))) {
        unchanged++;
        continue;
      }
      newFiles++;
      let a = null; try {a = analyzeSession(file, dataRoot);} catch (error) {throw Error('cannot scan changed source '+rel+': '+error.message);}
      if (!a.stats.incoming && !a.stats.completedCandidates && !a.stats.legacyImages)continue;
      a.relPath = rel; sessions.push(a);
    }
    for (const s of sessions) {
      aggregate([s], owner);
      const old = new Map(db.prepare('SELECT uid,text,status,branch_status,platform_message_id,source_seq,active_seq,replayed FROM messages WHERE session_id=?').all(s.sessionId).map(x => [x.uid, x]));
      for (const m of s.messages) {const p = old.get(m.uid); if (!p || p.text !== m.text || p.status !== m.status || p.branch_status !== m.branchStatus || p.platform_message_id !== m.platformMessageId || p.source_seq !== m.sourceSeq || p.active_seq !== m.activeSeq || p.replayed !== (m.replayed ? 1 : 0))affected++;}
      writeSession(db, s, at);
    }
    if (sessions.length) {db.prepare('INSERT INTO sync_audit(at,action,changed_sessions,messages_affected,detail) VALUES (?,?,?,?,?)').run(at, 'incremental', sessions.length, affected, JSON.stringify({scanned: allFiles.length, unchanged, changed: newFiles}));}
    setMeta(db, 'updated_at', at); db.exec('COMMIT');
    return {ok: true, out: target, scannedFiles: allFiles.length, unchangedFiles: unchanged, changedFiles: newFiles, changedSessions: sessions.length, messagesAffected: affected, changedSessionIds: sessions.map(s => s.sessionId), reportAt: now()};
  } finally {
    db.close(); // SQLite rolls back an unfinished transaction when the connection closes.
  }
}

export function verifyArchive({out, dataRoot} = {}) {
  const target = assertArchivePath(out); if (!fs.existsSync(target))throw Error('archive not found'); const db = connect(target), errors = [], warnings = []; let checkedFiles = 0;
  try {
    const quick = db.prepare('PRAGMA integrity_check').all().map(x => x.integrity_check); if (quick.some(x => x !== 'ok'))errors.push('sqlite integrity_check failed');
    const schema = db.prepare('PRAGMA foreign_key_check').all(); if (schema.length)errors.push('foreign key violations: '+schema.length);
    if (getMeta(db, 'schema_version') !== '1')errors.push('unknown schema version');
    const msgs = db.prepare('SELECT uid,origin_kind,status,branch_status,platform_message_id,conversation_type,speaker_id,replayed,text,delivery_status FROM messages').all();
    const incoming = msgs.filter(m => m.origin_kind === 'qq-user'); const pids = new Set(), dups = [];
    for (const m of incoming) {if (!m.platform_message_id) {errors.push('incoming without platform id: '+m.uid); continue;}if (pids.has(m.platform_message_id))dups.push(m.uid); pids.add(m.platform_message_id);}
    if (dups.length)errors.push('duplicate platform ids: '+dups.length);
    const rewound = incoming.filter(m => m.branch_status === 'rewound'); const activeReplayed = incoming.filter(m => m.replayed === 1);
    for (const m of activeReplayed)if (m.status !== 'delivered' || !m.platform_message_id)errors.push('invalid replay merge: '+m.uid);
    const sources = db.prepare('SELECT session_id,frame_count,compressed_sha256 FROM sources').all(); if (!sources.length)errors.push('no source cursors');
    const links = db.prepare(`SELECT ma.message_uid,a.sha256,a.source_path,a.bytes,a.status,a.direction FROM message_attachments ma JOIN attachments a ON a.sha256=ma.sha256`).all();
    for (const l of links) {
      checkedFiles++; if (l.status !== 'present') {errors.push('missing attachment '+l.sha256); continue;}
      try {const b = fs.readFileSync(l.source_path); if (!fs.statSync(l.source_path).isFile())throw Error('not file'); if (sha256(b) !== l.sha256)errors.push('attachment content hash mismatch '+l.sha256); if (b.length !== l.bytes)errors.push('attachment size stored mismatch '+l.sha256);}
      catch (error) {errors.push('attachment unreadable '+l.sha256);}
    }
    for (const m of msgs)if (m.origin_kind === 'old-dsh-final-candidate' && m.delivery_status !== 'legacy_generated_candidate_unconfirmed')errors.push('assistant candidate mislabelled as delivered: '+m.uid);
    for (const m of msgs)if (m.origin_kind === 'legacy-qq_send_image' && m.status === 'legacy_claimed_sent')warnings.push('legacy tool only claimed sent, no platform id: '+m.uid);
    if (!activeReplayed.length && incoming.some(m => m.status === 'rewound'))warnings.push('rewound messages without an active replay candidate');
    const counts = {incoming: incoming.length, incomingOwnerPrivate: incoming.filter(m => m.conversation_type === 'private' && m.speaker_id === 'qq:'+getMeta(db, 'owner')).length, group: incoming.filter(m => m.conversation_type === 'group').length,
      rewoundOriginal: rewound.length, activeReplayed: activeReplayed.length, finalReplyCandidates: msgs.filter(m => m.origin_kind === 'old-dsh-final-candidate').length, legacyToolImages: msgs.filter(m => m.origin_kind === 'legacy-qq_send_image').length,
      legacyClaimedSent: msgs.filter(m => m.status === 'legacy_claimed_sent').length, attachments: links.length, uniqueAttachments: new Set(links.map(l => l.sha256)).size, attachmentFilesChecked: checkedFiles, sourceSessions: sources.length};
    return {ok: errors.length === 0, counts, errors, warnings, verifiedAt: now()};
  } finally {db.close();}
}

export function recentMessages({out, owner, limit = 12} = {}) {
  const db = connect(assertArchivePath(out), true); try {
    owner = String(owner ?? getMeta(db, 'owner') ?? '').replace(/^qq:/u, ''); if (!owner)throw Error('owner required');
    const rows = db.prepare(`SELECT uid,role,origin_kind,conversation_type,conversation_id,speaker_id,text,platform_message_id,sent_at,occurred_at,status,delivery_status,turn_id FROM messages
      WHERE channel='qq' AND conversation_type='private' AND conversation_id=? AND (speaker_id=? OR role='assistant') AND (origin_kind IN ('qq-user','old-dsh-final-candidate'))
      ORDER BY occurred_at DESC,source_seq DESC,uid DESC LIMIT ?`).all(owner, 'qq:'+owner, Math.max(1, Math.min(100, Number(limit) || 12)));
    return {owner, order: 'chronological', messages: rows.reverse()};
  } finally {db.close();}
}

export function queryHistory({out, owner, conversationId, type, query, before, limit = 30} = {}) {
  const db = connect(assertArchivePath(out), true); try {
    owner = String(owner ?? getMeta(db, 'owner') ?? '').replace(/^qq:/u, ''); const where = ["m.channel='qq'"], args = [];
    if (type) {where.push('m.conversation_type=?'); args.push(type);}if (conversationId) {where.push('m.conversation_id=?'); args.push(String(conversationId));}
    if (!conversationId) {where.push("m.conversation_type='private'"); where.push('m.conversation_id=?'); args.push(owner);}
    if (query) {where.push("m.text LIKE ? ESCAPE '\\'"); args.push('%'+String(query).replace(/[\\%_]/gu, '\\$&')+'%');}
    if (before) {where.push('(m.occurred_at < ? OR (m.occurred_at = ? AND m.uid < ?))'); args.push(before, before, String(before));}
    const n = Math.max(1, Math.min(100, Number(limit) || 30)); args.push(n);
    const rows = db.prepare(`SELECT m.uid,m.role,m.origin_kind,m.conversation_type,m.conversation_id,m.speaker_id,m.text,m.platform_message_id,m.sent_at,m.occurred_at,m.status,m.delivery_status,m.turn_id,
      (SELECT group_concat(a.sha256) FROM message_attachments ma JOIN attachments a ON a.sha256=ma.sha256 WHERE ma.message_uid=m.uid) attachment_hashes
      FROM messages m WHERE ${where.join(' AND ')} ORDER BY m.occurred_at DESC,m.uid DESC LIMIT ?`).all(...args);
    return {items: rows.reverse(), hasMore: rows.length === n, nextBefore: rows[0]?.occurred_at ?? null};
  } finally {db.close();}
}

function readExistingMemory(file) {
  if (!file)return []; if (!fs.existsSync(file))throw Error('existing memory file not found: '+file); const raw = fs.readFileSync(file, 'utf8').trim(); if (!raw)return [];
  if (raw.startsWith('[')) {const arr = JSON.parse(raw); if (!Array.isArray(arr))throw Error('existing memory JSON must be an array'); return arr;}
  return raw.split(/\r?\n/u).filter(Boolean).map((line, index) => {try {return JSON.parse(line);} catch {throw Error('invalid memory JSONL line '+(index+1));}});
}
function normText(value) {return String(value ?? '').normalize('NFKC').replace(/\s+/gu, '').toLowerCase();}
function grams(value) {const s = normText(value), out = new Set(); for (let i = 0; i<s.length-1; i++)out.add(s.slice(i, i+2)); return out;}
function similarity(a, b) {const x = grams(a), y = grams(b); if (!x.size || !y.size)return 0; let hit = 0; for (const g of x)if (y.has(g))hit++; return hit/(x.size+y.size-hit);}
function opposition(a, b) {const pairs = [['喜欢', '不喜欢'], ['喜欢', '讨厌'], ['是', '不是'], ['要', '不要'], ['爱', '不爱'], ['想', '不想']]; return pairs.some(([x, y]) => (a.includes(x) && b.includes(y)) || (a.includes(y) && b.includes(x)));}

/** Produce a reviewable plan for the EXISTING unified memory importer. It never writes memory. */
export function memoryPlan({out, existing, owner} = {}) {
  const db = connect(assertArchivePath(out), true); try {
    owner = String(owner ?? getMeta(db, 'owner') ?? '').replace(/^qq:/u, ''); if (!owner)throw Error('owner required');
    const existingRows = readExistingMemory(existing); const normalizedExisting = existingRows.map((item, index) => ({item, index, text: item.text ?? item.content ?? '', norm: normText(item.text ?? item.content ?? ''), kind: item.kind ?? null}));
    const rows = db.prepare(`SELECT uid,text,occurred_at FROM messages WHERE origin_kind='qq-user' AND conversation_type='private' AND speaker_id=? AND branch_status='active_branch' AND status='delivered' ORDER BY occurred_at,uid`).all('qq:'+owner);
    const grouped = new Map(); for (const row of rows) {const norm = normText(row.text); if (!norm)continue; if (!grouped.has(norm))grouped.set(norm, {text: row.text, norm, sourceUids: [], occurredAt: row.occurred_at}); grouped.get(norm).sourceUids.push(row.uid);}
    const plan = [], summary = {messagesConsidered: rows.length, uniqueCandidateTexts: grouped.size, add: 0, duplicate: 0, conflict: 0};
    for (const candidate of grouped.values()) {
      let exact = normalizedExisting.find(x => x.norm === candidate.norm);
      const label = 'legacy-private-message';
      if (exact) {plan.push({action: 'skip_duplicate', sourceUids: candidate.sourceUids, existingId: exact.item.id ?? String(exact.index), reason: 'exact normalized text already in unified memory', text: candidate.text}); summary.duplicate++;}
      else {
        const maybe = normalizedExisting.map(x => ({x, score: similarity(candidate.norm, x.norm)})).filter(x => (opposition(candidate.norm, x.x.norm) && x.score >= 0.28) || x.score >= 0.82).sort((a, b) => b.score-a.score)[0];
        if (maybe)plan.push({action: 'review_conflict', sourceUids: candidate.sourceUids, existingId: maybe.x.item.id ?? String(maybe.x.index), similarity: Number(maybe.score.toFixed(3)), reason: opposition(candidate.norm, maybe.x.norm) ? 'possibly opposing statement; existing memory must not be overwritten automatically' : 'very similar to existing memory; review before merging', candidateText: candidate.text, existingText: maybe.x.text}); else plan.push({action: 'suggest_distill', label, sourceUids: candidate.sourceUids, text: candidate.text, occurredAt: candidate.occurredAt, reason: 'candidate evidence only; distill through existing unified memory pipeline, never inject raw chat wholesale'});
        if (maybe)summary.conflict++; else summary.add++;
      }
    }
    return {schemaVersion: 1, owner, existingCount: existingRows.length, summary, plan, note: 'No memory database was written. Conflicts are flagged for review, duplicates skipped, raw messages remain evidence in the archive.'};
  } finally {db.close();}
}

function argValue(args, name) {const i = args.indexOf('--'+name); if (i<0)return undefined; const v = args[i+1]; return v && !v.startsWith('--') ? v : true;}
function usage() {return `legacy-qq-import.mjs <command> [options]
  preflight  --data-root DATA [--sessions-root DIR] [--owner QQ]          read-only report, no target written
  import     --data-root DATA --out ARCHIVE.sqlite [--owner QQ]           atomic new archive
  incremental --data-root DATA --out ARCHIVE.sqlite [--owner QQ]          append/rewind safe idempotent sync
  verify     --out ARCHIVE.sqlite                                        integrity + attachment SHA + label checks
  recent     --out ARCHIVE.sqlite [--owner QQ] [--limit N]               last owner private messages, chronological
  history    --out ARCHIVE.sqlite [--owner QQ] [--type private|group] [--conversation ID] [--query TEXT] [--before ISO] [--limit N]
  memory-plan --out ARCHIVE.sqlite [--existing memory.jsonl]             reviewable plan for existing unified memory; writes nothing
  selftest                                                               synthetic fixture only`;
}
function main() {
  const [command, ...args] = process.argv.slice(2); if (!command || ['help', '--help', '-h'].includes(command)) {console.log(usage()); return 0;}
  const dataRoot = argValue(args, 'data-root'), sessionsRoot = argValue(args, 'sessions-root'), out = argValue(args, 'out'), owner = argValue(args, 'owner'), limit = argValue(args, 'limit');
  let result; switch (command) {
    case 'preflight':result = preflight({dataRoot, sessionsRoot, owner}); break;
    case 'import':result = importArchive({dataRoot, sessionsRoot, out, owner}); break;
    case 'incremental':result = incrementalSync({dataRoot, sessionsRoot, out, owner}); break;
    case 'verify':result = verifyArchive({out}); break;
    case 'recent':result = recentMessages({out, owner, limit}); break;
    case 'history':result = queryHistory({out, owner, conversationId: argValue(args, 'conversation'), type: argValue(args, 'type'), query: argValue(args, 'query'), before: argValue(args, 'before'), limit}); break;
    case 'memory-plan':{const plan = memoryPlan({out, existing: argValue(args, 'existing'), owner}); if (argValue(args, 'plan-out'))fs.writeFileSync(argValue(args, 'plan-out'), JSON.stringify(plan, null, 2)); result = plan; break;}
    default:throw Error('unknown command: '+command+'\n'+usage());
  }
  console.log(JSON.stringify(result, null, 2)); return command === 'verify' && !result.ok ? 2 : 0;
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {try {process.exitCode = main();} catch (error) {console.error(JSON.stringify({ok: false, error: String(error?.message ?? error)})); process.exitCode = 1;}}
