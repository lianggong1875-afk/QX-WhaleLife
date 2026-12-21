/** 私密任务交接与项目进度 SQLite 交换层，负责任务队列、认领回执、Runner 鉴权与受控经验共享。 */
import { DatabaseSync } from "node:sqlite";
import { transaction } from "../../assets/private-store.mjs";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const ID = /^[A-Za-z0-9_-]{1,128}$/u;
const check = (ok, message) => { if (!ok) throw Error(message); };
const id = x => { check(typeof x === "string" && ID.test(x), "invalid-id"); return x; };
const KIND = new Set(["succeeded", "failed", "uncertain"]);
const PROGRESS = new Set(["ended", "failed", "stopped"]);
const MAX_OUTSTANDING = 256;
const digest = v => createHash("sha256").update(v).digest();
export const TASK_SENSITIVE_RE = /(?:\b(?:sessdata|bili[_-]?jct|skey|api[_ -]?(?:key|token)(?:[_-]?raw)?|cookie|authorization|password|secret|access[_-]?token|refresh[_-]?token)["']?\s*[:=]|\bbearer\s+|\bsk-[A-Za-z0-9_-]{12,}|-----BEGIN [A-Z ]+PRIVATE KEY-----)/iu;
const restrictedPath = /https?:\/\/[^\s]*[?&](?:token|key|secret|auth|sig)=|(?:^|[\s(])[A-Za-z]:[\\/]|(?:^|\s)(?:~\/|\/home\/|\/Users\/)/iu;
const CONTROL_SINGLE = /[\p{Cc}\p{Cf}]/u;
const CONTROL_MULTILINE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\p{Cf}]/u;
const shareable = (value, max, multiline = false) =>
  typeof value === "string" && value.trim() && value.length <= max &&
  !(multiline ? CONTROL_MULTILINE : CONTROL_SINGLE).test(value) &&
  !TASK_SENSITIVE_RE.test(value) && !restrictedPath.test(value);
const textValue = (value, max, multiline = false) => {
  check(shareable(value, max, multiline), "invalid-or-sensitive-summary");
  return value.trim().replace(/\r\n?/gu, "\n").replace(/ {2,}/gu, " ");
};
const validToken = t => typeof t === "string" && /^[A-Za-z0-9_-]{32,128}$/u.test(t);

function taskOutcome(state) {
  if (state === "queued") return "awaiting-claim";
  if (state === "cancelled") return "not-started";
  if (state === "succeeded" || state === "failed") return "runner-reported";
  return "unknown";
}

const toRow = row => {
  if (!row) return null;
  const ownerControl = row.state === "cancelled" || (row.state === "uncertain" && row.result === null);
  const outcome = taskOutcome(row.state);
  return {
    id: row.id, title: row.title, summary: row.brief, status: row.state,
    ...(row.result === null ? {} : { resultSummary: row.result, archiveRef: row.archive_ref, provenance: "runner-reported" }),
    ...(ownerControl ? { provenance: "owner-control" } : {}),
    terminal: !["queued", "claimed"].includes(row.state),
    outcomeKnown: outcome === "runner-reported" || outcome === "not-started",
    outcome,
    canCancel: row.state === "queued",
    canMarkUncertain: row.state === "claimed",
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
};

const schema = states => "CREATE TABLE qx07_exchange (" +
  "tenant TEXT NOT NULL,id TEXT NOT NULL,title TEXT NOT NULL,brief TEXT NOT NULL," +
  "state TEXT NOT NULL CHECK(state IN (" + states.map(s => "'" + s + "'").join(",") + "))," +
  "worker TEXT, claim_id TEXT, result TEXT, archive_ref TEXT, created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL," +
  "PRIMARY KEY(tenant,id), UNIQUE(tenant,claim_id)) STRICT";
const original = ["queued", "claimed", "succeeded", "failed", "uncertain"];
const upgraded = [...original, "cancelled"];
const normalize = sql => sql.replace(/\s+/gu, "").toLowerCase();
const storedSchema = db => db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='qx07_exchange'").get()?.sql;

function migrate(db) {
  db.exec("PRAGMA busy_timeout=1500; BEGIN IMMEDIATE");
  try {
    const found = storedSchema(db);
    if (!found) {
      db.exec(schema(upgraded));
    } else if (normalize(found) === normalize(schema(original))) {
      // Atomic rewrite. The older host also sees cancelled rows as terminal,
      // never queued, after switching back to the older program.
      check(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE tbl_name='qx07_exchange' AND type IN ('trigger','index') AND sql IS NOT NULL").get().n === 0,
        "exchange-schema-customized");
      db.exec("ALTER TABLE qx07_exchange RENAME TO qx07_exchange_legacy;" + schema(upgraded) + ";" +
        "INSERT INTO qx07_exchange SELECT tenant,id,title,brief,state,worker,claim_id,result,archive_ref,created_at,updated_at FROM qx07_exchange_legacy;" +
        "DROP TABLE qx07_exchange_legacy;");
    } else {
      check(normalize(found) === normalize(schema(upgraded)), "exchange-schema-unsupported");
    }
    db.exec("CREATE TABLE IF NOT EXISTS qx07_direct_progress (" +
      "tenant TEXT NOT NULL, source TEXT NOT NULL, grant_id TEXT NOT NULL," +
      "sequence INTEGER NOT NULL, status TEXT, note TEXT NOT NULL DEFAULT '', observed_at INTEGER," +
      "withdrawn INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(tenant,source)) STRICT");
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

const selectTask = "SELECT * FROM qx07_exchange WHERE tenant=? AND id=?";

function readRow(db, tenant, key, detail = false) {
  if (detail) return toRow(db.prepare(selectTask).get(tenant, id(key)));
  const status = "SELECT id,state FROM qx07_exchange WHERE tenant=?";
  const row = key === undefined
    ? db.prepare(status + " ORDER BY rowid DESC LIMIT 1").get(tenant)
    : db.prepare(status + " AND id=?").get(tenant, id(key));
  return row ? { id: row.id, status: row.state } : null;
}

const privateTenant = scope => { check(scope?.kind === "private", "private-scope-required"); return id(scope.id); };

export function readTaskReceipt(path, scope, key, { detail = false } = {}) {
  const tenant = privateTenant(scope);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const found = normalize(storedSchema(db) ?? "");
    check([original, upgraded].some(states => found === normalize(schema(states))), "exchange-schema-unsupported");
    return readRow(db, tenant, key, detail);
  } finally {
    db.close();
  }
}

export const taskDraft = ({ id: key, title, summary }) => ({
  id: id(key), title: textValue(title, 160, false), summary: textValue(summary, 1200, true),
});

function prepareExchangeStatements(db) {
  return {
    get: db.prepare(selectTask),
    byClaim: db.prepare("SELECT * FROM qx07_exchange WHERE tenant=? AND claim_id=?"),
    next: db.prepare("SELECT id FROM qx07_exchange WHERE tenant=? AND state='queued' ORDER BY created_at,id LIMIT 1"),
    insert: db.prepare("INSERT INTO qx07_exchange VALUES(?,?,?,?,'queued',NULL,NULL,NULL,NULL,?,?)"),
    claim: db.prepare("UPDATE qx07_exchange SET state='claimed',worker=?,claim_id=?,updated_at=max(updated_at,?) WHERE tenant=? AND id=? AND state='queued'"),
    finish: db.prepare("UPDATE qx07_exchange SET state=?,result=?,archive_ref=?,updated_at=max(updated_at,?) WHERE tenant=? AND id=? AND state='claimed'"),
    mark: db.prepare("UPDATE qx07_exchange SET state=?,updated_at=max(updated_at,?) WHERE tenant=? AND id=? AND state=?"),
    outstanding: db.prepare("SELECT count(*) AS n FROM qx07_exchange WHERE tenant=? AND state IN ('queued','claimed')"),
    getProject: db.prepare("SELECT * FROM qx07_direct_progress WHERE tenant=? AND source=?"),
    approveProject: db.prepare("INSERT INTO qx07_direct_progress(tenant,source,grant_id,sequence) VALUES(?,?,?,0) " +
      "ON CONFLICT(tenant,source) DO UPDATE SET grant_id=excluded.grant_id,sequence=0,revision=revision+1"),
    saveProgress: db.prepare("UPDATE qx07_direct_progress SET sequence=?,status=?,observed_at=?,withdrawn=0,revision=revision+1 WHERE tenant=? AND source=?"),
    saveProjectNote: db.prepare("UPDATE qx07_direct_progress SET note=?,revision=revision+1 WHERE tenant=? AND source=?"),
    hideProgress: db.prepare("UPDATE qx07_direct_progress SET note='',withdrawn=1,revision=revision+1 WHERE tenant=? AND source=?"),
  };
}

// Keep only immutable references on the live grant. Never follow a correction automatically.
const isEligibleExperience = row => row?.active && row.origin === "owner-note" && row.kind === "history" && shareable(row.text, 240);
const experienceCard = ({ id: expId, version, text }) => ({ id: expId, version, text });

function liveExperiences(experiences, refs = []) {
  return refs.flatMap(({ id: expId, version }) => {
    const row = experiences.current(expId);
    return isEligibleExperience(row) && row.version === version ? [experienceCard(row)] : [];
  });
}

function applyOwnerDecision(ctx, s, key, to) {
  ctx.scopeCheck(s);
  id(key);
  const cancel = to === "cancelled";
  const from = cancel ? "queued" : "claimed";
  return ctx.within(() => {
    const row = ctx.stmts.get.get(ctx.tenant, key);
    check(row, "task-not-found");
    if (row.state === to) return toRow(row);
    check(row.state === from, cancel ? "cannot-cancel-after-claim" : "cannot-mark-uncertain");
    check(ctx.stmts.mark.run(to, ctx.stamp(), ctx.tenant, key, from).changes === 1,
      cancel ? "unconfirmed-cancellation" : "unconfirmed-uncertainty");
    return toRow(ctx.stmts.get.get(ctx.tenant, key));
  });
}

function createTaskRow(ctx, input, onlyNew = false) {
  const { id: key, title, summary } = taskDraft(input);
  const row = ctx.stmts.get.get(ctx.tenant, key);
  if (row) {
    check(!onlyNew && row.title === title && row.brief === summary, "request-id-conflict");
    return key;
  }
  check(ctx.stmts.outstanding.get(ctx.tenant).n < MAX_OUTSTANDING, "queue-capacity");
  const now = ctx.stamp();
  ctx.stmts.insert.run(ctx.tenant, key, title, summary, now, now);
  return key;
}

function bindTaskClaim(ctx, key, worker, claimId) {
  check(ctx.stmts.claim.run(worker, claimId, ctx.stamp(), ctx.tenant, key).changes === 1, "unconfirmed-claim");
  return { isReplay: false, task: toRow(ctx.stmts.get.get(ctx.tenant, key)) };
}

function validateReceiver(ctx, token, input) {
  ctx.verify(token);
  const { directory, preset, sandbox, approval } = input;
  const validDir = typeof directory === "string" && directory.length <= 1024 &&
    /^(?:[A-Za-z]:[\\/]|\/(?!\/))/u.test(directory) && !/[\p{Cc}\p{Cf}]/u.test(directory);
  check(validDir && ["ask", "never"].includes(approval) &&
    ["read-only", "workspace-write", "danger-full-access", "custom"].includes(sandbox), "bad-receiver");
  return { worker: id(input.worker), claimId: id(input.claimId), directory, preset: id(preset), sandbox, approval };
}

function selectAuthorizedProject(ctx, project) {
  const row = ctx.stmts.getProject.get(ctx.tenant, project.source);
  check(row?.grant_id === project.key, "project-grant-changed");
  return row;
}

function editProjectNote(ctx, s, project, revision, note) {
  ctx.scopeCheck(s);
  const cleaned = note !== null && note !== "" ? textValue(note, 240) : note;
  ctx.within(() => {
    const row = selectAuthorizedProject(ctx, project);
    check(row.revision === revision, "project-changed");
    if (cleaned === null) ctx.stmts.hideProgress.run(ctx.tenant, project.source);
    else ctx.stmts.saveProjectNote.run(cleaned, ctx.tenant, project.source);
  });
}

function shareProjectExperience(ctx, s, project, { publication, id: expId, version, share }) {
  ctx.scopeCheck(s);
  selectAuthorizedProject(ctx, project);
  check(ctx.experiences && publication === (project.publication ?? 0), "project-changed");
  const previous = project.refs?.find(r => r.id === expId && r.version === version);
  if (share === true) {
    const selected = liveExperiences(ctx.experiences, project.refs);
    check(!previous && selected.length < 3 && liveExperiences(ctx.experiences, [{ id: expId, version }]).length === 1, "experience-changed");
    project.refs = selected.map(r => ({ id: r.id, version: r.version })).concat({ id: expId, version });
  } else {
    check(share === false && previous, "experience-changed");
    project.refs = project.refs.filter(r => r !== previous);
  }
  project.publication = publication + 1;
}

function recordProjectProgress(ctx, project, input) {
  const validKeys = Object.keys(input).every(key => ["worker", "grant", "sequence", "status"].includes(key));
  check(validKeys && Number.isSafeInteger(input.sequence) && input.sequence > 0 && PROGRESS.has(input.status),
    "invalid-project-progress");
  return ctx.within(() => {
    const row = selectAuthorizedProject(ctx, project);
    check(input.sequence >= row.sequence, "old-project-progress");
    if (input.sequence === row.sequence) check(input.status === row.status, "progress-conflict");
    else ctx.stmts.saveProgress.run(input.sequence, input.status, ctx.stamp(), ctx.tenant, project.source);
    return { sequence: input.sequence, status: input.status };
  });
}

function claimNextTask(ctx, token, input) {
  ctx.verify(token);
  const worker = ctx.boundWorker(input?.worker);
  const claimId = id(input?.claimId);
  return ctx.within(() => {
    const duplicate = ctx.stmts.byClaim.get(ctx.tenant, claimId);
    if (duplicate) {
      check(duplicate.worker === worker, "claim-id-conflict");
      return { isReplay: true, task: toRow(duplicate) };
    }
    const row = ctx.stmts.next.get(ctx.tenant);
    if (!row) return null;
    return bindTaskClaim(ctx, row.id, worker, claimId);
  });
}

function completeTaskClaim(ctx, token, input) {
  ctx.verify(token);
  const key = id(input?.id);
  const claimId = id(input?.claimId);
  const worker = ctx.boundWorker(input?.worker);
  const status = input.status;
  const summary = textValue(input.summary, 1200);
  const archiveRef = input.archiveRef == null ? null : id(input.archiveRef);
  check(KIND.has(status), "invalid-terminal-state");
  return ctx.within(() => {
    const row = ctx.stmts.get.get(ctx.tenant, key);
    check(row?.worker === worker && row?.claim_id === claimId, "claim-mismatch");
    if (row.state !== "claimed") {
      check(row.state === status && row.result === summary && row.archive_ref === archiveRef, "receipt-conflict");
      return toRow(row);
    }
    check(ctx.stmts.finish.run(status, summary, archiveRef, ctx.stamp(), ctx.tenant, key).changes === 1, "unconfirmed-receipt");
    return toRow(ctx.stmts.get.get(ctx.tenant, key));
  });
}

function buildExchangeApi(ctx) {
  return Object.freeze({
    submit(s, input) {
      ctx.scopeCheck(s);
      return ctx.within(() => toRow(ctx.stmts.get.get(ctx.tenant, createTaskRow(ctx, input))));
    },
    receiver: (token, input) => validateReceiver(ctx, token, input),
    projectOffer(token, input) {
      const target = validateReceiver(ctx, token, input);
      check(Object.keys(input).every(key => Object.hasOwn(target, key) || key === "source" || key === "label"), "invalid-project-offer");
      return { ...target, source: id(input.source), label: textValue(input.label, 120) };
    },
    approveProject(s, project) {
      ctx.scopeCheck(s);
      ctx.stmts.approveProject.run(ctx.tenant, project.source, project.key);
    },
    project(s, project, { includeExperiences = true } = {}) {
      ctx.scopeCheck(s);
      const row = selectAuthorizedProject(ctx, project);
      return {
        revision: row.revision, note: row.note,
        activity: row.status && !row.withdrawn ? { status: row.status, at: row.observed_at } : null,
        ...(ctx.experiences && includeExperiences ? { publication: project.publication ?? 0, experiences: liveExperiences(ctx.experiences, project.refs) } : {}),
      };
    },
    editProject: (s, project, revision, note) => editProjectNote(ctx, s, project, revision, note),
    projectPeer(token, project, input) {
      ctx.verify(token);
      check(project && project.key === input.grant && project.worker === input.worker, "invalid-project-peer");
    },
    projectRead(project, action, input) {
      check(Object.keys(input).length === 2, "invalid-project-read");
      const row = selectAuthorizedProject(ctx, project);
      if (action === "decision") return project.shared ? row.note : null;
      return liveExperiences(ctx.experiences, project.refs).map(record => record.text);
    },
    findExperiences(s, project, query) {
      ctx.scopeCheck(s);
      selectAuthorizedProject(ctx, project);
      check(ctx.experiences && typeof query === "string" && query.trim() && query.length <= 120, "invalid-search");
      return ctx.experiences.search(query.trim(), 100).filter(isEligibleExperience).slice(0, 8).map(experienceCard);
    },
    shareExperience: (s, project, opts) => shareProjectExperience(ctx, s, project, opts),
    projectProgress: (project, input) => recordProjectProgress(ctx, project, input),
    assign(s, input, receiver) {
      ctx.scopeCheck(s);
      // A one-shot handoff never drains the manual queue, even during a retry.
      return ctx.within(() => bindTaskClaim(ctx, createTaskRow(ctx, input, true), ctx.boundWorker(receiver.worker), id(receiver.claimId)));
    },
    status: (s, key) => { ctx.scopeCheck(s); return readRow(ctx.db, ctx.tenant, key); },
    receipt: (s, key) => { ctx.scopeCheck(s); return readRow(ctx.db, ctx.tenant, key, true); },
    cancel: (s, key) => applyOwnerDecision(ctx, s, key, "cancelled"),
    markUncertain: (s, key) => applyOwnerDecision(ctx, s, key, "uncertain"),
    claim: (token, input) => claimNextTask(ctx, token, input),
    complete: (token, input) => completeTaskClaim(ctx, token, input),
    close: () => ctx.db.close(),
  });
}

/** @param {string} path @param {{scope?:any, runnerToken?:string, clock?:()=>number, experiences?:any}} [options] */
export function openTaskExchange(path, { scope, runnerToken, clock = Date.now, experiences } = {}) {
  const tenant = privateTenant(scope);
  check(validToken(runnerToken), "invalid-runner-token");
  const expected = digest(runnerToken);
  const verify = t => { check(validToken(t) && timingSafeEqual(expected, digest(t)), "runner-auth-required"); };
  // Keep the existing ledger shape; grant rotation changes the worker identity stored for new claims.
  const boundWorker = worker => "v1:" + createHmac("sha256", expected).update(id(worker)).digest("hex");
  const db = new DatabaseSync(path);
  try {
    migrate(db);
  } catch (e) {
    db.close();
    throw e;
  }
  const stamp = () => {
    const n = clock();
    check(Number.isSafeInteger(n) && n >= 0, "invalid-clock");
    return n;
  };
  const ctx = {
    db, tenant, stmts: prepareExchangeStatements(db),
    verify, boundWorker, stamp, experiences,
    scopeCheck: s => check(s?.kind === "private" && s.id === tenant, "scope-mismatch"),
    within: fn => transaction(db, fn),
  };
  return buildExchangeApi(ctx);
}
