import { actor, award, event, notify, rule, sorted, translationVersion, version } from './model.js';
import type {
  Desk, Language, Requirement, Translation, TranslationDeposit, TranslationGrant,
} from './model.js';
import { checksum, enumeration, id, ids, integer, list, object, requirement, restrict, string } from './input.js';
import type { Inputs } from './input.js';
import { fingerprint } from './digest.js';
import { cover } from './rights.js';

/* ------------------------------------------------------------------ */
/* 译本登记                                                            */
/* ------------------------------------------------------------------ */

function firstDefined(data: Inputs, ...keys: string[]) {
  for (const key of keys) if (data[key] !== undefined) return data[key];
  return undefined;
}

/** 找到包含该原稿入选版本的冻结决议；活动台账只有一次正式冻结。 */
export function selectedDecision(state: Desk, workId: string, sourceVersion: number, decisionId?: string) {
  if (decisionId !== undefined) {
    const decision = state.decisions.find(row => row.id === decisionId);
    rule(decision, 'missing-decision', '找不到该评选决议', 404);
    rule(decision.rows.some(row => row.work === workId && row.version === sourceVersion &&
      row.result === 'selected'), 'not-selected', '该决议未入选此原稿版本', 409);
    return decision;
  }
  const candidates = state.decisions.filter(decision => decision.rows.some(row =>
    row.work === workId && row.version === sourceVersion && row.result === 'selected'));
  rule(candidates.length > 0, 'not-selected', '该原稿版本尚未入选，不能登记译本', 409);
  return candidates.toSorted((a, b) => b.at - a.at)[0];
}

function readScopes(data: Inputs, context: string): Requirement[] | undefined {
  if (data.scopes !== undefined) {
    return list(data.scopes, context + '.scopes', 1, 40, (raw, path) => {
      const value = object(raw, path);
      restrict(value, ['language', 'use', 'region', 'starts', 'ends'], path);
      return requirement(value);
    });
  }
  if (data.scope !== undefined) {
    const value = object(data.scope, context + '.scope');
    restrict(value, ['language', 'use', 'region', 'starts', 'ends'], context + '.scope');
    return [requirement(value)];
  }
  return undefined;
}

/** 译本核对范围：显式指定优先，否则取规程中面向该译入语的全部需求范围。 */
export function translationScopes(state: Desk, tr: Translation, data?: Inputs): Requirement[] {
  const explicit = data ? readScopes(data, 'translation') : undefined;
  if (explicit !== undefined) return explicit;
  return state.policy.demand.filter(scope => scope.language === tr.language);
}

export function registerTranslation(state: Desk, by: string, data: Inputs) {
  restrict(data, [
    'id', 'previous', 'version', 'work', 'decision', 'sourceVersion', 'source', 'originalVersion',
    'language', 'targetLanguage', 'title', 'translators', 'translator',
    'summary', 'abstract', 'checksum', 'materialChecksum', 'materialDigest',
    'text', 'note', 'correction',
  ], 'translation');
  const idValue = id(data.id, 'translation.id');
  const workId = id(data.work, 'translation.work');
  const manuscript = version(state, workId, integer(
    firstDefined(data, 'sourceVersion', 'source', 'originalVersion') ?? 1,
    'sourceVersion', 1, 1000));
  const sourceVersion = manuscript.version;
  const language = enumeration(firstDefined(data, 'language', 'targetLanguage'),
    ['zh', 'en', 'es'] as const, 'language') as Language;
  const title = string(data.title, 'translation.title', 160);
  const summary = string(firstDefined(data, 'summary', 'abstract'), 'translation.summary', 2000);
  const materialChecksum = checksum(firstDefined(data, 'checksum', 'materialChecksum', 'materialDigest'),
    'translation.checksum');
  const note = data.note === undefined && data.correction === undefined ? undefined
    : string(firstDefined(data, 'note', 'correction'), 'translation.note', 1000);
  const text = data.text === undefined ? undefined : string(data.text, 'translation.text', 30000);

  const translators = data.translators !== undefined
    ? ids(data.translators, 'translators', 1, 12)
    : ids([data.translator], 'translator', 1, 1);
  for (const person of translators) actor(state, person);

  const decisionInput = data.decision === undefined ? undefined : id(data.decision, 'decision');
  const decision = selectedDecision(state, workId, sourceVersion, decisionInput);

  const current = state.translations.findLast(row => row.id === idValue);
  let nextVersion: number;
  if (data.previous !== undefined) {
    const predecessor = integer(data.previous, 'previous', 0, 1000);
    rule((current?.version ?? 0) === predecessor, 'stale-version', '译本版本链已变更，请按最新勘误版本登记', 409);
    if (current) {
      rule(current.work === workId && current.decision === decision.id && current.language === language,
        'translation-chain', '勘误版本不得改变对应原稿、入选决议或译入语', 409);
    }
    nextVersion = predecessor + 1;
  } else if (data.version !== undefined) {
    nextVersion = integer(data.version, 'version', 1, 1000);
    rule(nextVersion === (current?.version ?? 0) + 1, 'stale-version', '译本版本号须接续已有版本', 409);
    if (current) {
      rule(current.work === workId && current.decision === decision.id && current.language === language,
        'translation-chain', '勘误版本不得改变对应原稿、入选决议或译入语', 409);
    }
  } else {
    rule(!current, 'stale-version', '译本已登记，请用 previous 登记勘误版本', 409);
    nextVersion = 1;
  }
  rule(!state.translations.some(row => row.id === idValue && row.version === nextVersion),
    'translation-conflict', '该译本版本已登记', 409);

  const operator = actor(state, by);
  rule(operator.role === 'editor' || translators.includes(by),
    'not-authorized', '只有编辑或该版译者可登记译本', 403);

  const row: Translation = {
    id: idValue, version: nextVersion, previous: nextVersion - 1, work: workId,
    sourceVersion, decision: decision.id, language, title, translators, summary, checksum: materialChecksum,
    ...(text !== undefined ? { text } : {}), ...(note !== undefined ? { note } : {}),
    registeredBy: by, registeredAt: state.now,
  };
  state.translations.push(row);
  event(state, by, 'translation-registered', {
    id: idValue, version: nextVersion, previous: row.previous, work: workId, sourceVersion,
    decision: decision.id, language, translators, checksum: materialChecksum,
    erratum: nextVersion > 1,
  }, workId);
  for (const person of [...manuscript.authors, ...translators]) {
    notify(state, person, 'translation-registered', idValue);
  }
  return row;
}

/* ------------------------------------------------------------------ */
/* 译本许可与逐人区间覆盖                                              */
/* ------------------------------------------------------------------ */

export interface CoverageGap {
  party: string;
  kind: 'author' | 'translator';
  language: Language;
  use: Requirement['use'];
  region: string;
  missing: { starts: number; ends: number };
}

export interface PartyCoverage {
  party: string;
  kinds: ('author' | 'translator')[];
  used: string[];
  gaps: { language: Language; use: Requirement['use']; region: string; starts: number; ends: number }[];
}

export interface TranslationCoverageResult {
  translation: string;
  version: number;
  asOf: number;
  scopes: Requirement[];
  complete: boolean;
  grantIds: string[];
  parties: PartyCoverage[];
  gaps: CoverageGap[];
}

/** 该译本版本的全部许可人：入选原稿作者 + 该版译者（同一人兼任时合并为一个许可主体）。 */
export function translationParties(state: Desk, tr: Translation) {
  const roles = new Map<string, Set<'author' | 'translator'>>();
  const manuscript = version(state, tr.work, tr.sourceVersion);
  for (const person of manuscript.authors) {
    const set = roles.get(person) ?? new Set<'author' | 'translator'>();
    set.add('author');
    roles.set(person, set);
  }
  for (const person of tr.translators) {
    const set = roles.get(person) ?? new Set<'author' | 'translator'>();
    set.add('translator');
    roles.set(person, set);
  }
  return [...roles.entries()].map(([party, kinds]) => ({ party, kinds: [...kinds] }))
    .sort((a, b) => sorted(a.party, b.party));
}

export function translationCoverage(
  state: Desk, translationId: string, trVersion: number, scopes: Requirement[], when: number,
  remaining = false,
): TranslationCoverageResult {
  const tr = translationVersion(state, translationId, trVersion);
  const parties = translationParties(state, tr);
  const grants = state.translationGrants.filter(g => g.translation === translationId && g.version === trVersion);
  const evaluated = scopes.map(scope => remaining ? { ...scope, starts: Math.max(scope.starts, when) } : scope)
    .filter(scope => scope.starts < scope.ends);
  const gaps: CoverageGap[] = [];
  const usedAll = new Set<string>();
  const partyViews: PartyCoverage[] = parties.map(({ party, kinds }) => {
    const own = grants.filter(g => g.party === party);
    const used = new Set<string>();
    const partyGaps: PartyCoverage['gaps'] = [];
    for (const scope of evaluated) {
      const result = cover(own, scope, when);
      for (const id of result.used) { used.add(id); usedAll.add(id); }
      for (const range of result.missing) {
        partyGaps.push({ language: scope.language, use: scope.use, region: scope.region, ...range });
        gaps.push({ party, kind: kinds[0] ?? 'author', language: scope.language, use: scope.use,
          region: scope.region, missing: { starts: range.starts, ends: range.ends } });
      }
    }
    return { party, kinds, used: [...used].sort(sorted), gaps: partyGaps };
  });
  return {
    translation: translationId, version: trVersion, asOf: when, scopes: evaluated,
    complete: gaps.length === 0,
    grantIds: [...usedAll].sort(sorted), parties: partyViews, gaps,
  };
}

export function translationCoverageAt(
  state: Desk, translationId: string, trVersion: number, when: number, remaining = false,
  scopes?: Requirement[],
) {
  const tr = translationVersion(state, translationId, trVersion);
  const resolved = scopes ?? translationScopes(state, tr);
  return translationCoverage(state, translationId, trVersion, resolved, when, remaining);
}

export function registerTranslationGrant(state: Desk, by: string, data: Inputs) {
  actor(state, by);
  restrict(data, [
    'id', 'translation', 'translationId', 'version', 'language', 'use', 'region',
    'starts', 'ends', 'party', 'kind',
  ], 'translation-grant');
  const key = id(data.id, 'translation-grant.id');
  const trId = id(firstDefined(data, 'translation', 'translationId'), 'translation');
  const trVersion = integer(data.version, 'version', 1, 1000);
  const tr = translationVersion(state, trId, trVersion);
  const manuscript = version(state, tr.work, tr.sourceVersion);
  const isAuthor = manuscript.authors.includes(by);
  const isTranslator = tr.translators.includes(by);
  rule(isAuthor || isTranslator, 'not-party', '只有对应入选原稿的作者或该译本版本的译者可登记译本许可', 403);
  if (data.party !== undefined) rule(id(data.party, 'party') === by, 'party-mismatch', '许可人须与操作执行人一致', 403);
  rule(!state.translationGrants.some(item => item.id === key), 'grant-conflict', '该译本授权编号已使用', 409);
  const scope = requirement(data);
  const row: TranslationGrant = {
    id: key, translation: tr.id, version: tr.version, work: tr.work, sourceVersion: tr.sourceVersion,
    party: by, kind: isTranslator ? 'translator' : 'author', at: state.now, ...scope,
  };
  state.translationGrants.push(row);
  event(state, by, 'translation-right-granted', {
    id: key, translation: tr.id, version: tr.version, kind: row.kind,
    language: row.language, use: row.use, region: row.region, starts: row.starts, ends: row.ends,
  }, tr.work);
  return row;
}

export function revokeTranslationGrant(state: Desk, by: string, data: Inputs) {
  restrict(data, ['id', 'reason'], 'translation-withdrawal');
  const key = id(data.id, 'translation-grant.id');
  const row = state.translationGrants.find(item => item.id === key && item.party === by);
  rule(row, 'missing-translation-grant', '找不到该译本许可', 404);
  rule(row.withdrawnAt === undefined, 'grant-closed', '该译本许可已撤回', 409);
  row.withdrawnAt = state.now;
  const reason = string(data.reason, 'reason');
  row.reason = reason;
  event(state, by, 'translation-right-revoked', {
    id: key, translation: row.translation, version: row.version, reason,
    language: row.language, use: row.use, region: row.region,
  }, row.work);

  const affected: string[] = [];
  for (const deposit of state.translationDeposits) {
    if (deposit.translation !== row.translation || deposit.version !== row.version) continue;
    if (deposit.status !== 'offered' && deposit.status !== 'accepted') continue;
    const coverage = translationCoverage(state, deposit.translation, deposit.version,
      deposit.scopes, state.now, true);
    if (coverage.complete) continue;
    deposit.status = deposit.status === 'accepted' ? 'recalled' : 'blocked';
    deposit.changedAt = state.now;
    deposit.reason = reason;
    affected.push(deposit.id);
    notify(state, deposit.storage, 'translation-deposit-' + deposit.status, deposit.id);
    event(state, by, 'translation-deposit-' + deposit.status,
      { deposit: deposit.id, reason, grant: key, lost: coverage.gaps }, deposit.work);
  }
  return { grant: row, affected };
}

/* ------------------------------------------------------------------ */
/* 译本入藏：邀约、签收、撤回确认与版本切换                              */
/* ------------------------------------------------------------------ */

export const translationCustodyEvents = new Set([
  'translation-deposit-offered', 'translation-deposit-accepted', 'translation-deposit-blocked',
  'translation-deposit-recalled', 'translation-deposit-superseded', 'translation-withdrawal-confirmed',
]);

export function findTranslationDeposit(state: Desk, name: string) {
  const row = state.translationDeposits.find(item => item.id === name);
  rule(row, 'missing-translation-deposit', '找不到该译本入藏事项', 404);
  return row;
}

function scopeTranslation(state: Desk, by: string, row: TranslationDeposit) {
  const role = actor(state, by).role;
  rule(role === 'editor' || (role === 'library' && row.storage === by),
    'missing-translation-deposit', '此身份找不到该译本入藏事项', 404);
}

export function translationTimeline(state: Desk, depositId: string) {
  return state.events.filter(line => translationCustodyEvents.has(line.type) &&
    line.data !== null && typeof line.data === 'object' &&
    (('deposit' in line.data && (line.data as Inputs).deposit === depositId) ||
      ('id' in line.data && (line.data as Inputs).id === depositId &&
        line.type === 'translation-deposit-offered')));
}

export function offerTranslation(state: Desk, by: string, data: Inputs) {
  actor(state, by, 'editor');
  restrict(data, [
    'id', 'translation', 'translationId', 'version', 'decision', 'storage', 'checksum',
    'scope', 'scopes',
  ], 'translation-offer');
  const idValue = id(data.id, 'id');
  const trId = id(firstDefined(data, 'translation', 'translationId'), 'translation');
  const trVersion = integer(data.version, 'version', 1, 1000);
  const tr = translationVersion(state, trId, trVersion);
  const decisionId = data.decision === undefined ? tr.decision : id(data.decision, 'decision');
  rule(decisionId === tr.decision, 'decision-mismatch', '邀约所引决议与译本登记来源不一致', 409);
  const decision = selectedDecision(state, tr.work, tr.sourceVersion, decisionId);
  const storage = actor(state, id(data.storage, 'storage'), 'library').id;
  const materialChecksum = checksum(data.checksum, 'checksum');
  rule(materialChecksum === tr.checksum, 'checksum-mismatch',
    '邀约摘要与该译本版本登记的译稿材料摘要不一致', 409);
  rule(!state.translationDeposits.some(row => row.id === idValue),
    'duplicate-offer', '该译本入藏编号已使用', 409);
  rule(!state.translationDeposits.some(row => row.translation === tr.id && row.version === tr.version &&
    row.storage === storage && (row.status === 'offered' || row.status === 'accepted')),
  'duplicate-offer', '该馆已有此译本版本进行中或已签收的办理', 409);

  const scopes = translationScopes(state, tr, data);
  rule(scopes.length > 0, 'translation-scope', '规程未声明该译入语的馆藏范围，且未指定核对范围', 409);
  const rights = translationCoverage(state, tr.id, tr.version, scopes, state.now, false);
  rule(rights.complete, 'insufficient-rights', '该译本版本尚未集齐全部作者与译者的覆盖许可', 409);

  const row: TranslationDeposit = {
    id: idValue, translation: tr.id, version: tr.version, work: tr.work, sourceVersion: tr.sourceVersion,
    decision: decision.id, storage, language: tr.language, title: tr.title,
    checksum: tr.checksum, summary: tr.summary, scopes, grantIds: rights.grantIds,
    status: 'offered', offeredAt: state.now, changedAt: state.now,
  };
  state.translationDeposits.push(row);
  notify(state, storage, 'translation-deposit-offered', idValue);
  event(state, by, 'translation-deposit-offered', {
    id: idValue, translation: tr.id, version: tr.version, storage, grantIds: rights.grantIds,
  }, tr.work);
  return row;
}

function depositParties(state: Desk, row: TranslationDeposit) {
  const tr = translationVersion(state, row.translation, row.version);
  return translationParties(state, tr).map(item => item.party);
}

export function acceptTranslation(state: Desk, by: string, data: Inputs) {
  actor(state, by, 'library');
  restrict(data, ['id', 'checksum'], 'translation-accept');
  const key = id(data.id, 'id');
  const row = state.translationDeposits.find(item => item.id === key && item.storage === by);
  rule(row, 'missing-translation-deposit', '没有为本馆办理的译本入藏邀约', 404);
  rule(row.status === 'offered', 'deposit-closed', '译本入藏邀约当前不可签收', 409);
  rule(row.checksum === checksum(data.checksum, 'checksum'),
    'checksum-mismatch', '馆藏译稿摘要与邀约中的版本摘要不一致', 409);
  const tr = translationVersion(state, row.translation, row.version);
  rule(tr.checksum === row.checksum && tr.summary === row.summary,
    'invalid-history', '译本版本材料无法核对', 500);

  const rights = translationCoverage(state, row.translation, row.version, row.scopes, state.now, false);
  rule(rights.complete, 'insufficient-rights', '签收复核时译本许可已变化', 409);

  const acceptedNow = state.translationDeposits.filter(item =>
    item.translation === row.translation && item.storage === by && item.status === 'accepted');
  const newer = acceptedNow.filter(item => item.version > row.version);
  rule(newer.length === 0, 'version-replaced',
    '本馆已接收更新的勘误版本，旧版不能再次签收', 409);

  row.status = 'accepted';
  row.acceptedAt = state.now;
  row.changedAt = state.now;
  row.grantIds = rights.grantIds;

  // 同一馆、同一译本的更旧已签收版本在新版明确接收后才切换为被替换；其他馆不受影响。
  const older = acceptedNow.filter(item => item.version < row.version)
    .sort((a, b) => b.version - a.version || sorted(a.id, b.id));
  for (const old of older) {
    old.status = 'superseded';
    old.changedAt = state.now;
    old.supersededBy = row.id;
    old.reason = '本馆已签收译本 v' + row.version + '，旧勘误版本被替换';
    event(state, by, 'translation-deposit-superseded', {
      deposit: old.id, supersededBy: row.id, translation: row.translation,
      oldVersion: old.version, version: row.version,
    }, row.work);
  }
  if (older[0]) row.replaces = older[0].id;

  const body = {
    deposit: row.id, translation: row.translation, version: row.version,
    work: row.work, sourceVersion: row.sourceVersion, decision: row.decision,
    storage: row.storage, language: row.language, checksum: row.checksum, summary: row.summary,
    grantIds: row.grantIds, scopes: row.scopes, acceptedAt: row.acceptedAt,
    replaces: row.replaces ?? null,
  };
  const receipt = { ...body, digest: fingerprint(body) };
  event(state, by, 'translation-deposit-accepted', receipt, row.work);
  for (const person of depositParties(state, row)) {
    notify(state, person, 'translation-deposit-accepted', row.id);
  }
  return receipt;
}

export function acknowledgeTranslationRecall(state: Desk, by: string, raw: Inputs) {
  actor(state, by, 'library');
  restrict(raw, ['id', 'checksum', 'note'], 'translation recall receipt');
  const row = findTranslationDeposit(state, id(raw.id, 'translation-deposit'));
  scopeTranslation(state, by, row);
  rule(row.status === 'recalled', 'wrong-state', '该译本入藏事项尚未撤销使用', 409);
  rule(row.checksum === checksum(raw.checksum, 'checksum'), 'checksum-mismatch', '确认材料摘要不一致', 409);
  const previous = translationTimeline(state, row.id)
    .find(line => line.type === 'translation-withdrawal-confirmed');
  if (previous) return previous.data;
  const note = string(raw.note, 'note', 1000);
  const body = { deposit: row.id, receivedAt: state.now, checksum: row.checksum, by, note };
  const reply = { ...body, digest: fingerprint(body) };
  event(state, by, 'translation-withdrawal-confirmed', reply, row.work);
  for (const person of depositParties(state, row)) {
    notify(state, person, 'translation-recall-confirmed', row.id);
  }
  return reply;
}

/* ------------------------------------------------------------------ */
/* 查询视图                                                            */
/* ------------------------------------------------------------------ */

function translationAccessible(state: Desk, who: { id: string; role: string }, tr: Translation) {
  if (who.role === 'editor') return true;
  if (who.role === 'library') {
    return state.translationDeposits.some(deposit => deposit.translation === tr.id && deposit.storage === who.id);
  }
  const manuscript = version(state, tr.work, tr.sourceVersion);
  return manuscript.authors.includes(who.id) || tr.translators.includes(who.id);
}

export function translationList(state: Desk, by: string) {
  const who = actor(state, by);
  const grouped = new Map<string, Translation[]>();
  for (const tr of state.translations) {
    if (!translationAccessible(state, who, tr)) continue;
    const rows = grouped.get(tr.id) ?? [];
    rows.push(tr);
    grouped.set(tr.id, rows);
  }
  const items = [...grouped.entries()].map(([id, rows]) => {
    const versions = rows.toSorted((a, b) => a.version - b.version);
    const latest = versions.at(-1)!;
    return {
      id, title: latest.title, language: latest.language, work: latest.work,
      sourceVersion: latest.sourceVersion, decision: latest.decision,
      translators: latest.translators, latestVersion: latest.version,
      versions: versions.map(tr => ({
        version: tr.version, previous: tr.previous, title: tr.title, language: tr.language,
        translators: tr.translators, summary: tr.summary, checksum: tr.checksum,
        note: tr.note ?? null, registeredAt: tr.registeredAt, registeredBy: tr.registeredBy,
      })),
      deposits: state.translationDeposits.filter(d => d.translation === id).length,
    };
  }).sort((a, b) => sorted(a.id, b.id));
  return { at: state.now, items };
}

export function translationDetail(state: Desk, by: string, idValue: string, versionFilter = 0) {
  const who = actor(state, by);
  const rows = state.translations.filter(tr => tr.id === idValue);
  rule(rows.length > 0, 'missing-translation', '找不到该译本', 404);
  const ordered = rows.toSorted((a, b) => a.version - b.version);
  const latest = ordered.at(-1)!;
  rule(translationAccessible(state, who, latest), 'missing-translation', '此身份找不到该译本', 404);
  if (versionFilter > 0) rule(rows.some(tr => tr.version === versionFilter), 'missing-translation', '找不到该译本版本', 404);
  const versions = ordered.map(tr => ({
    ...tr,
    coverage: translationCoverageAt(state, tr.id, tr.version, state.now, false),
    deposits: state.translationDeposits.filter(d => d.translation === tr.id && d.version === tr.version)
      .map(d => ({
        id: d.id, storage: d.storage, status: d.status, checksum: d.checksum,
        offeredAt: d.offeredAt, acceptedAt: d.acceptedAt ?? null, changedAt: d.changedAt,
        replaces: d.replaces ?? null, supersededBy: d.supersededBy ?? null, reason: d.reason ?? null,
      })),
  }));
  return { at: state.now, id: idValue, requestedVersion: versionFilter || null, latestVersion: latest.version, versions };
}

export function translationUsage(state: Desk, by: string, raw: unknown) {
  const operator = actor(state, by);
  const spec = object(raw, 'translation usage check');
  restrict(spec, ['translation', 'version', 'at', 'scope', 'scopes'], 'translation usage check');
  const tr = translationVersion(state, id(spec.translation, 'translation'),
    integer(spec.version, 'version', 1, 1000));
  const accessible = operator.role === 'editor' ||
    (operator.role === 'library' && state.translationDeposits.some(d => d.translation === tr.id && d.storage === by)) ||
    version(state, tr.work, tr.sourceVersion).authors.includes(by) || tr.translators.includes(by);
  rule(accessible, 'not-authorized', '无法查看此译本的许可覆盖', 403);
  const at = spec.at === undefined ? state.now : integer(spec.at, 'at', 0, state.now);
  const scopes = translationScopes(state, tr, spec);
  const result = translationCoverage(state, tr.id, tr.version, scopes, at, false);
  return { ...result, digest: fingerprint(result) };
}

export function translationLibraryView(state: Desk, by: string) {
  actor(state, by, 'library');
  return state.translationDeposits.filter(row => row.storage === by).map(row => {
    const tr = state.translations.find(item => item.id === row.translation && item.version === row.version);
    const entitlement = translationCoverage(state, row.translation, row.version, row.scopes, state.now, true);
    const receipt = state.events.findLast(event => event.type === 'translation-deposit-accepted' &&
      event.data !== null && typeof event.data === 'object' && 'deposit' in event.data &&
      (event.data as Inputs).deposit === row.id)?.data ?? null;
    return {
      ...row, translators: tr?.translators ?? [], materialSummary: row.summary,
      everAccepted: row.acceptedAt !== undefined, active: row.status === 'accepted',
      entitlement, receipt,
    };
  });
}

export function translationCustodyView(state: Desk, by: string, name: string) {
  const row = findTranslationDeposit(state, name);
  scopeTranslation(state, by, row);
  const tr = translationVersion(state, row.translation, row.version);
  const timeline = translationTimeline(state, row.id);
  const acknowledgement = timeline.findLast(line => line.type === 'translation-withdrawal-confirmed') ?? null;
  const access = translationCoverage(state, row.translation, row.version, row.scopes, state.now, true);
  return {
    at: state.now, kind: 'translation', translation: tr, deposit: row, events: timeline,
    remainsInUse: row.status === 'accepted' && access.complete,
    confirmationPending: row.status === 'recalled' && !acknowledgement,
    access,
  };
}

export function translationManifest(state: Desk, by: string, from: number, to: number) {
  actor(state, by, 'library');
  rule(from < to, 'invalid-window', '馆藏对账时间范围须有效', 400);
  const rows = state.translationDeposits.filter(item => item.storage === by && item.offeredAt < to)
    .flatMap(item => {
      const tr = translationVersion(state, item.translation, item.version);
      const decision = state.decisions.find(d => d.id === item.decision);
      rule(decision, 'missing-decision', '找不到译本对应的评选决议', 500);
      const history = translationTimeline(state, item.id);
      const activity = history.filter(line => line.at >= from && line.at < to)
        .map(({ at, type, number }) => ({ at, type, number }));
      if (!activity.length && item.status !== 'accepted') return [];
      const verified = translationCoverage(state, item.translation, item.version, item.scopes, state.now, true);
      const receipt = history.find(line => line.type === 'translation-deposit-accepted')?.data ?? null;
      return [{
        id: item.id, kind: 'translation' as const, translation: item.translation, version: item.version,
        work: item.work, sourceVersion: item.sourceVersion, title: tr.title, language: item.language,
        translators: tr.translators, summary: item.summary,
        decision: decision.id, decisionHash: decision.digest, checksum: item.checksum,
        activity, receipt, currentStatus: item.status, acceptedAt: item.acceptedAt ?? null,
        updatedAt: item.changedAt, replaces: item.replaces ?? null, supersededBy: item.supersededBy ?? null,
        withdrawalConfirmedAt: history.find(line => line.type === 'translation-withdrawal-confirmed')?.at ?? null,
        futureUse: item.status === 'accepted' && verified.complete, grants: verified.grantIds,
      }];
    });
  rows.sort((a, b) => sorted(a.id, b.id));
  const body = { at: state.now, revision: state.revision, receiver: by, kind: 'translation', interval: { from, to }, rows };
  return { ...body, digest: fingerprint(body) };
}

export function translationHandoff(state: Desk, by: string, decisionId: string) {
  actor(state, by, 'editor');
  const decision = state.decisions.find(row => row.id === decisionId);
  rule(decision, 'missing-decision', '找不到该评选决议', 404);
  const ids = [...new Set(state.translations.filter(tr => tr.decision === decisionId).map(tr => tr.id))].sort(sorted);
  const translations = ids.map(idValue => {
    const versions = state.translations.filter(tr => tr.id === idValue).toSorted((a, b) => a.version - b.version);
    const latest = versions.at(-1)!;
    return {
      id: idValue, title: latest.title, language: latest.language, work: latest.work,
      sourceVersion: latest.sourceVersion,
      versions: versions.map(tr => ({
        version: tr.version, checksum: tr.checksum, summary: tr.summary, translators: tr.translators,
        note: tr.note ?? null, registeredAt: tr.registeredAt,
        coverage: translationCoverageAt(state, tr.id, tr.version, state.now, false),
        deposits: state.translationDeposits.filter(d => d.translation === idValue && d.version === tr.version)
          .map(d => ({
            id: d.id, storage: d.storage, status: d.status, acceptedAt: d.acceptedAt ?? null,
            changedAt: d.changedAt, replaces: d.replaces ?? null, supersededBy: d.supersededBy ?? null,
          })),
      })),
    };
  });
  return { decision: decision.id, decisionDigest: decision.digest, at: state.now, translations };
}

/* ------------------------------------------------------------------ */
/* 离线凭单与核验                                                      */
/* ------------------------------------------------------------------ */

function translationPermitFields(raw: unknown) {
  const input = object(raw, 'translation permit');
  restrict(input, [
    'decision', 'decisionHash', 'work', 'version', 'title', 'category', 'language', 'authors',
    'translation', 'translationVersion', 'translationLanguage', 'translationTitle',
    'translators', 'summary', 'checksum', 'scopes',
  ], 'translation permit');
  return {
    decision: id(input.decision, 'permit.decision'),
    decisionHash: checksum(input.decisionHash, 'permit.decisionHash'),
    work: id(input.work, 'permit.work'),
    version: integer(input.version, 'permit.version', 1, 1000),
    title: string(input.title, 'permit.title', 160),
    category: enumeration(input.category, ['novel', 'short'] as const, 'permit.category'),
    language: enumeration(input.language, ['zh', 'en', 'es'] as const, 'permit.language'),
    authors: ids(input.authors, 'permit.authors', 1, 12),
    translation: id(input.translation, 'permit.translation'),
    translationVersion: integer(input.translationVersion, 'permit.translationVersion', 1, 1000),
    translationLanguage: enumeration(input.translationLanguage, ['zh', 'en', 'es'] as const, 'permit.translationLanguage'),
    translationTitle: string(input.translationTitle, 'permit.translationTitle', 160),
    translators: ids(input.translators, 'permit.translators', 1, 12),
    summary: string(input.summary, 'permit.summary', 2000),
    checksum: checksum(input.checksum, 'permit.checksum'),
    scopes: list(input.scopes, 'permit.scopes', 1, 40, (scopeRaw, path) => {
      const scope = object(scopeRaw, path);
      restrict(scope, ['language', 'use', 'region', 'starts', 'ends'], path);
      return requirement(scope);
    }),
  };
}

function translationReceiptCheck(value: Inputs, permit: ReturnType<typeof translationPermitFields>, issuedAt: number) {
  restrict(value, [
    'deposit', 'translation', 'version', 'work', 'sourceVersion', 'decision', 'storage', 'language',
    'checksum', 'summary', 'grantIds', 'scopes', 'acceptedAt', 'replaces', 'digest',
  ], 'translation receipt');
  const { digest, ...receipt } = value;
  id(receipt.deposit, 'receipt.deposit');
  id(receipt.translation, 'receipt.translation');
  id(receipt.work, 'receipt.work');
  id(receipt.decision, 'receipt.decision');
  id(receipt.storage, 'receipt.storage');
  integer(receipt.version, 'receipt.version', 1, 1000);
  integer(receipt.sourceVersion, 'receipt.sourceVersion', 1, 1000);
  enumeration(receipt.language, ['zh', 'en', 'es'] as const, 'receipt.language');
  checksum(receipt.checksum, 'receipt.checksum');
  string(receipt.summary, 'receipt.summary', 2000);
  const grantIds = ids(receipt.grantIds, 'receipt.grantIds', 1, 12000);
  list(receipt.scopes, 'receipt.scopes', 1, 40, (scopeRaw, path) => {
    const scope = object(scopeRaw, path);
    restrict(scope, ['language', 'use', 'region', 'starts', 'ends'], path);
    return requirement(scope);
  });
  integer(receipt.acceptedAt, 'receipt.acceptedAt');
  if (receipt.replaces !== null) id(receipt.replaces, 'receipt.replaces');
  const matched = receipt.acceptedAt === issuedAt && receipt.decision === permit.decision &&
    receipt.work === permit.work && receipt.sourceVersion === permit.version &&
    receipt.translation === permit.translation && receipt.version === permit.translationVersion &&
    receipt.language === permit.translationLanguage && receipt.checksum === permit.checksum &&
    receipt.summary === permit.summary && digest === fingerprint(receipt);
  return { matched, grantIds };
}

function translationGrantFields(raw: unknown, path: string): TranslationGrant {
  const input = object(raw, path);
  restrict(input, [
    'id', 'translation', 'version', 'work', 'sourceVersion', 'party', 'kind', 'at',
    'language', 'use', 'region', 'starts', 'ends',
  ], path);
  return {
    id: id(input.id, path + '.id'),
    translation: id(input.translation, path + '.translation'),
    version: integer(input.version, path + '.version', 1, 1000),
    work: id(input.work, path + '.work'),
    sourceVersion: integer(input.sourceVersion, path + '.sourceVersion', 1, 1000),
    party: id(input.party, path + '.party'),
    kind: enumeration(input.kind, ['author', 'translator'] as const, path + '.kind'),
    at: integer(input.at, path + '.at'),
    ...requirement(input),
  };
}

export interface TranslationVerificationGap {
  party: string;
  language: Language;
  use: Requirement['use'];
  region: string;
  starts: number;
  ends: number;
}

export interface TranslationVerificationResult {
  valid: boolean;
  kind: 'translation';
  packageHash: boolean;
  links: boolean;
  grants: boolean;
  gaps: TranslationVerificationGap[];
  reference: string;
  acceptedAt: number;
}

function verifyTranslationGrants(raw: unknown, wantedIds: string[], permit: ReturnType<typeof translationPermitFields>, at: number):
    { referenced: boolean; gaps: TranslationVerificationGap[] } {
  const rows = list(raw, 'grants', 1, 12000, (entry, path) => translationGrantFields(entry, path));
  const actual = new Set(rows.map(row => row.id));
  const parties = [...new Set([...permit.authors, ...permit.translators])].sort(sorted);
  const shape = rows.length === actual.size && actual.size === wantedIds.length &&
    wantedIds.every(key => actual.has(key)) && rows.every(row =>
      row.translation === permit.translation && row.version === permit.translationVersion &&
      row.work === permit.work && row.sourceVersion === permit.version && row.at <= at &&
      row.language === permit.translationLanguage && parties.includes(row.party));
  const gaps: TranslationVerificationGap[] = [];
  for (const party of parties) {
    const grants = rows.filter(row => row.party === party);
    for (const scope of permit.scopes) {
      for (const range of cover(grants, scope, at).missing) {
        gaps.push({ party, language: scope.language, use: scope.use, region: scope.region,
          starts: range.starts, ends: range.ends });
      }
    }
  }
  return { referenced: shape, gaps };
}

export function verifyTranslationPackage(value: unknown): TranslationVerificationResult {
  const data = object(value, 'translation package');
  restrict(data, ['schema', 'kind', 'issuedAt', 'permit', 'receipt', 'grants', 'digest'], 'translation package');
  rule(data.schema === 2, 'invalid-package', '译本入藏凭单版本不可读', 400);
  rule(data.kind === 'translation', 'invalid-package', '不是译本入藏凭单', 400);
  const { digest, ...body } = data;
  checksum(digest, 'digest');
  const expectedHash = fingerprint(body) === digest;
  const time = integer(data.issuedAt, 'issuedAt');
  const permit = translationPermitFields(object(data.permit, 'permit'));
  const receipt = object(data.receipt, 'receipt');
  const links = translationReceiptCheck(receipt, permit, time);
  const authorization = verifyTranslationGrants(data.grants, links.grantIds, permit, time);
  const grantsOk = authorization.referenced && authorization.gaps.length === 0;
  return {
    valid: expectedHash && links.matched && grantsOk,
    kind: 'translation', packageHash: expectedHash, links: links.matched, grants: grantsOk,
    gaps: authorization.gaps, reference: (receipt as Inputs).deposit as string, acceptedAt: time,
  };
}

export function translationProof(state: Desk, by: string, name: string) {
  const row = findTranslationDeposit(state, name);
  scopeTranslation(state, by, row);
  const accepted = translationTimeline(state, row.id)
    .find(line => line.type === 'translation-deposit-accepted');
  rule(accepted && row.acceptedAt !== undefined, 'missing-acceptance', '尚无译本签收回执', 409);
  const decision = award(state, row.decision);
  const rank = decision.rows.find(r => r.work === row.work && r.version === row.sourceVersion);
  rule(rank?.result === 'selected', 'invalid-history', '找不到当时已签定的入选记录', 500);
  const manuscript = version(state, row.work, row.sourceVersion);
  const tr = translationVersion(state, row.translation, row.version);
  const permit = {
    decision: decision.id, decisionHash: decision.digest,
    work: manuscript.id, version: manuscript.version, title: manuscript.title,
    category: manuscript.category, language: manuscript.language, authors: manuscript.authors,
    translation: tr.id, translationVersion: tr.version, translationLanguage: tr.language,
    translationTitle: tr.title, translators: tr.translators,
    summary: tr.summary, checksum: tr.checksum, scopes: row.scopes,
  };
  const receipt = object(accepted.data, 'archived translation receipt');
  const grantIds = receipt.grantIds;
  rule(Array.isArray(grantIds) && grantIds.every(item => typeof item === 'string'),
    'invalid-history', '译本回执的授权范围无法复核', 500);
  // 凭单保留签收当时所引用的许可来源；撤回标记不回写历史凭单。
  const grants = state.translationGrants
    .filter(g => (grantIds as string[]).includes(g.id))
    .map(({ withdrawnAt: _withdrawn, reason: _reason, ...grant }) => grant);
  const body = { schema: 2, kind: 'translation', permit, receipt, grants, issuedAt: accepted.at };
  const output = { ...body, digest: fingerprint(body) };
  rule(verifyTranslationPackage(output).valid, 'invalid-history', '译本历史凭单无法核验', 500);
  return output;
}

/* 兼容别名：部分调用方可能使用复数/另一种命名。 */
export const registerTranslationVersion = registerTranslation;
export const addTranslation = registerTranslation;
export const submitTranslation = registerTranslation;
export const registerErratum = registerTranslation;
export const registerCorrection = registerTranslation;
export const registerTranslationRight = registerTranslationGrant;
export const registerTranslationLicense = registerTranslationGrant;
export const grantTranslation = registerTranslationGrant;
export const revokeTranslationRight = revokeTranslationGrant;
export const revokeTranslationLicense = revokeTranslationGrant;
export const offerTranslationDeposit = offerTranslation;
export const translationOffer = offerTranslation;
export const acceptTranslationDeposit = acceptTranslation;
export const translationAccept = acceptTranslation;
export const acknowledgeTranslation = acknowledgeTranslationRecall;
export const proofTranslation = translationProof;
export const translationView = translationDetail;
export const translationCustody = translationCustodyView;
export const verifyTranslation = verifyTranslationPackage;
