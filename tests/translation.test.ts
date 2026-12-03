import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import type { Inputs } from '../src/input.js';
import type { Requirement, Translation } from '../src/model.js';
import { application } from '../src/http.js';
import { Store } from '../src/store.js';
import { samplePolicy } from '../src/sample.js';
import { fingerprint } from '../src/digest.js';
import {
  translationCoverage, translationCustodyView, translationDetail, translationHandoff,
  translationLibraryView, translationProof, verifyTranslationPackage,
} from '../src/translation.js';
import { completeRights, desk, digest, fails, offer as originalOffer, submission, winner } from './fixtures.js';

const MATERIAL_V1 = digest;                 // 'f' * 64，与既有夹具一致
const MATERIAL_V2 = 'a'.repeat(64);         // 勘误版材料摘要
const EN_CATALOG = { language: 'en', use: 'public-catalog', region: 'Local', starts: 160, ends: 250 } as const;

type Fixture = ReturnType<typeof desk>;

interface AcceptReceipt {
  deposit: string;
  translation: string;
  version: number;
  replaces: string | null;
  grantIds: string[];
  digest: string;
}

function registerTr(f: Fixture, fields: Inputs = {}, at = 100, id = 'TrBlue'): Translation {
  return f.op<Translation>('registerTranslation', 'Editor', at, {
    id, previous: 0, work: 'ManuscriptA', sourceVersion: 1, decision: 'Awards',
    language: 'en', title: '雾中的图书馆（英译）', translators: ['Quill', 'Fern'],
    summary: '英译本摘要：海雾、图书馆与人物的追寻。', checksum: MATERIAL_V1, ...fields,
  });
}

function trGrant(f: Fixture, id: string, party: string, fields: Inputs = {}, at = 101,
  tr = 'TrBlue', version = 1) {
  return f.op('registerTranslationGrant', party, at, {
    id, translation: tr, version, ...EN_CATALOG, ...fields,
  });
}

function grantAllParties(f: Fixture, tr = 'TrBlue', version = 1, parties = ['Lark', 'Jun', 'Quill', 'Fern'], at = 101) {
  parties.forEach((party, index) => trGrant(f, `TG-${tr}-v${version}-${party}`, party, {}, at + index, tr, version));
}

function trOffer(f: Fixture, id: string, storage = 'Library', at = 110, fields: Inputs = {}) {
  return f.op('offerTranslation', 'Editor', at, {
    id, translation: 'TrBlue', version: 1, storage, checksum: MATERIAL_V1, ...fields,
  });
}

function trAccept(f: Fixture, id: string, by = 'Library', at = 120, checksum = MATERIAL_V1): AcceptReceipt {
  return f.op<AcceptReceipt>('acceptTranslation', by, at, { id, checksum });
}

/** 完整跑通：入选 -> 译本登记 -> 四方许可 -> 两馆邀约签收。 */
function baseTranslation(f: Fixture, opts: { translators?: string[]; parties?: string[] } = {}) {
  winner(f);
  const translators = opts.translators ?? ['Quill', 'Fern'];
  const parties = opts.parties ?? [...['Lark', 'Jun'], ...translators];
  registerTr(f, { translators });
  grantAllParties(f, 'TrBlue', 1, parties, 101);
  trOffer(f, 'D-Lib', 'Library', 110);
  trOffer(f, 'D-Branch', 'Branch', 111);
  trAccept(f, 'D-Lib', 'Library', 120);
  trAccept(f, 'D-Branch', 'Branch', 121);
  return { translators, parties };
}

test('译本只能登记在已入选原稿版本上，并记录译者、来源版本与译稿材料', t => {
  const f = desk();
  t.after(() => f.close());

  // 仅有来稿、尚未入选时不能登记译本
  const bare = desk();
  t.after(() => bare.close());
  bare.op('submit', 'Lark', 4, submission());
  fails(() => registerTr(bare, { decision: undefined }), 'not-selected');
  fails(() => registerTr(bare, { decision: undefined, sourceVersion: 9 }), 'missing-work');

  winner(f);
  const row = registerTr(f);
  assert.equal(row.version, 1);
  assert.equal(row.previous, 0);
  assert.equal(row.work, 'ManuscriptA');
  assert.equal(row.sourceVersion, 1);
  assert.equal(row.decision, 'Awards');
  assert.deepEqual(row.translators, ['Fern', 'Quill']);
  assert.equal(row.checksum, MATERIAL_V1);
  assert.equal(f.state.translations.length, 1);

  fails(() => registerTr(f, { previous: 0 }), 'stale-version');
  fails(() => registerTr(f, { translators: ['Ghost'] }), 'not-authorized');
  fails(() => f.op('registerTranslation', 'Rook', 101, {
    id: 'TrX', previous: 0, work: 'ManuscriptA', sourceVersion: 1, decision: 'Awards',
    language: 'en', title: 'x', translators: ['Quill'], summary: 's', checksum: MATERIAL_V1,
  }), 'not-authorized');

  const erratum = registerTr(f, {
    previous: 1, version: undefined, checksum: MATERIAL_V2, note: '勘误：修订第三章译名与注释',
    summary: '英译本勘误版摘要。',
  }, 130);
  assert.equal(erratum.version, 2);
  assert.equal(erratum.previous, 1);
  assert.equal(erratum.note, '勘误：修订第三章译名与注释');
  fails(() => registerTr(f, { previous: 1, checksum: MATERIAL_V2 }, 131), 'stale-version');
  fails(() => registerTr(f, { previous: 2, language: 'zh', checksum: MATERIAL_V2 }, 132), 'translation-chain');
  const erratum3 = registerTr(f, { previous: 2, checksum: 'b'.repeat(64), note: '二次勘误' }, 132);
  assert.equal(erratum3.version, 3);
  // 译者本人可以登记自己参与的译本
  const self = f.op<Translation>('registerTranslation', 'Quill', 133, {
    id: 'TrQuill', previous: 0, work: 'ManuscriptA', sourceVersion: 1, decision: 'Awards',
    language: 'es', title: 'La biblioteca', translators: ['Quill'], summary: 'resumen', checksum: MATERIAL_V1,
  });
  assert.equal(self.registeredBy, 'Quill');
});

test('多名作者与译者须逐人覆盖全程；跨人前后半段不能顶替，同人相邻区间可拼接且来源可核对', t => {
  const f = desk();
  t.after(() => f.close());
  winner(f);
  const scope: Requirement = { language: 'en', use: 'public-catalog', region: 'Local', starts: 100, ends: 200 };
  registerTr(f, { id: 'TrSplit', translators: ['Quill'] }, 100, 'TrSplit');

  // Lark 只许可前半段（另有一份地区不符的全段许可，不能计入）
  trGrant(f, 'S-Lark-A', 'Lark', { translation: 'TrSplit', starts: 100, ends: 150 }, 101, 'TrSplit');
  trGrant(f, 'S-Lark-Remote', 'Lark', { translation: 'TrSplit', region: 'Remote', starts: 100, ends: 200 }, 102, 'TrSplit');
  // Jun 只许可后半段
  trGrant(f, 'S-Jun-B', 'Jun', { translation: 'TrSplit', starts: 150, ends: 200 }, 103, 'TrSplit');
  // 译者 Quill 许可全程
  trGrant(f, 'S-Q-Full', 'Quill', { translation: 'TrSplit', starts: 100, ends: 200 }, 104, 'TrSplit');

  let coverage = translationCoverage(f.state, 'TrSplit', 1, [scope], 105);
  assert.equal(coverage.complete, false);
  const gapByParty = Object.fromEntries(coverage.gaps.map(g => [g.party, g.missing]));
  assert.deepEqual(gapByParty['Lark'], { starts: 150, ends: 200 });
  assert.deepEqual(gapByParty['Jun'], { starts: 100, ends: 150 });
  assert.equal(coverage.gaps.some(g => g.party === 'Quill'), false);
  assert.ok(!coverage.grantIds.includes('S-Lark-Remote'));
  fails(() => trOffer(f, 'D-Split', 'Library', 106, { translation: 'TrSplit', scope }), 'insufficient-rights');
  assert.equal(f.state.translationDeposits.length, 0);

  // 为 Lark 补齐后半段（相邻拼接），为 Jun 补齐前半段
  trGrant(f, 'S-Lark-B', 'Lark', { translation: 'TrSplit', starts: 150, ends: 200 }, 107, 'TrSplit');
  trGrant(f, 'S-Jun-A', 'Jun', { translation: 'TrSplit', starts: 100, ends: 150 }, 108, 'TrSplit');
  coverage = translationCoverage(f.state, 'TrSplit', 1, [scope], 109);
  assert.equal(coverage.complete, true);
  const larkView = coverage.parties.find(p => p.party === 'Lark')!;
  assert.deepEqual(larkView.used.sort(), ['S-Lark-A', 'S-Lark-B']);
  assert.deepEqual(larkView.kinds, ['author']);
  const quillView = coverage.parties.find(p => p.party === 'Quill')!;
  assert.deepEqual(quillView.kinds, ['translator']);

  trOffer(f, 'D-Split', 'Library', 110, { translation: 'TrSplit', scope });
  const receipt = trAccept(f, 'D-Split', 'Library', 111);
  assert.equal(receipt.deposit, 'D-Split');
  assert.ok(receipt.grantIds.includes('S-Lark-A'));
  assert.ok(receipt.grantIds.includes('S-Lark-B'));
  assert.ok(!receipt.grantIds.includes('S-Lark-Remote'));
});

test('新勘误版登记不使已签收旧版失效；两馆各自验收、各自切换，互不代换', t => {
  const f = desk();
  t.after(() => f.close());
  baseTranslation(f);

  const libraryOld = f.state.translationDeposits.find(d => d.id === 'D-Lib')!;
  const branchOld = f.state.translationDeposits.find(d => d.id === 'D-Branch')!;
  assert.equal(libraryOld.status, 'accepted');
  assert.equal(branchOld.status, 'accepted');
  assert.equal(translationCustodyView(f.state, 'Library', 'D-Lib').remainsInUse, true);
  assert.equal(translationCustodyView(f.state, 'Branch', 'D-Branch').remainsInUse, true);

  // 登记 v2 勘误版；此时 v2 尚无许可
  registerTr(f, { previous: 1, checksum: MATERIAL_V2, note: '勘误版' }, 130);
  const detailAfterErrata = translationDetail(f.state, 'Editor', 'TrBlue');
  assert.equal(detailAfterErrata.latestVersion, 2);
  const v2BeforeRights = detailAfterErrata.versions.find(v => v.version === 2)!;
  assert.equal(v2BeforeRights.coverage.complete, false);
  // 旧版在新稿到来后仍可继续使用
  assert.equal(f.state.translationDeposits.find(d => d.id === 'D-Lib')!.status, 'accepted');
  assert.equal(f.state.translationDeposits.find(d => d.id === 'D-Branch')!.status, 'accepted');
  assert.equal(translationCustodyView(f.state, 'Library', 'D-Lib').remainsInUse, true);

  // v2 材料摘要不符不能邀约
  fails(() => trOffer(f, 'D-Lib-v2', 'Library', 131, { version: 2, checksum: MATERIAL_V1 }), 'checksum-mismatch');
  // v2 许可未齐不能邀约
  fails(() => trOffer(f, 'D-Lib-v2', 'Library', 132, { version: 2, checksum: MATERIAL_V2 }), 'insufficient-rights');
  assert.equal(f.state.translationDeposits.length, 2);

  grantAllParties(f, 'TrBlue', 2, ['Lark', 'Jun', 'Quill', 'Fern'], 133);
  trOffer(f, 'D-Lib-v2', 'Library', 137, { version: 2, checksum: MATERIAL_V2 });
  trOffer(f, 'D-Branch-v2', 'Branch', 138, { version: 2, checksum: MATERIAL_V2 });

  // 只有 Library 明确接收新版
  const libReceipt = trAccept(f, 'D-Lib-v2', 'Library', 140, MATERIAL_V2);
  assert.equal(libReceipt.version, 2);
  assert.equal(libReceipt.replaces, 'D-Lib');
  const libOldAfter = f.state.translationDeposits.find(d => d.id === 'D-Lib')!;
  const libNew = f.state.translationDeposits.find(d => d.id === 'D-Lib-v2')!;
  assert.equal(libOldAfter.status, 'superseded');
  assert.equal(libOldAfter.supersededBy, 'D-Lib-v2');
  assert.equal(libNew.status, 'accepted');
  // Branch 未验收，仍停在 v1，其 v2 邀约仍待签收
  assert.equal(f.state.translationDeposits.find(d => d.id === 'D-Branch')!.status, 'accepted');
  assert.equal(f.state.translationDeposits.find(d => d.id === 'D-Branch-v2')!.status, 'offered');
  assert.equal(translationCustodyView(f.state, 'Branch', 'D-Branch').remainsInUse, true);
  fails(() => translationCustodyView(f.state, 'Branch', 'D-Lib'), 'missing-translation-deposit');

  // Branch 不同时间验收，只切换本馆
  trAccept(f, 'D-Branch-v2', 'Branch', 141, MATERIAL_V2);
  assert.equal(f.state.translationDeposits.find(d => d.id === 'D-Branch')!.status, 'superseded');
  assert.equal(f.state.translationDeposits.find(d => d.id === 'D-Branch-v2')!.status, 'accepted');
  assert.equal(f.state.translationDeposits.find(d => d.id === 'D-Lib')!.supersededBy, 'D-Lib-v2');

  const handoff = translationHandoff(f.state, 'Editor', 'Awards');
  const blue = handoff.translations.find(item => item.id === 'TrBlue')!;
  assert.deepEqual(blue.versions.map(v => v.version), [1, 2]);
  const v2Lib = blue.versions.find(v => v.version === 2)!.deposits.find(d => d.id === 'D-Lib-v2')!;
  assert.equal(v2Lib.status, 'accepted');
});

test('作者撤回译制许可的某范围后，受影响版本按失去的使用期停用；其他译本与原稿不受影响', t => {
  const f = desk();
  t.after(() => f.close());
  winner(f);
  // 原稿馆藏仍走原有授权与入藏流程
  completeRights(f);
  originalOffer(f, 'DepositOne', 120);
  f.op('accept', 'Library', 122, { id: 'DepositOne', checksum: digest });

  // 受影响译本 TrW：三许可人各登记全程
  registerTr(f, { id: 'TrW', translators: ['Quill'], title: 'W' }, 130, 'TrW');
  trGrant(f, 'W-Lark', 'Lark', { translation: 'TrW' }, 131, 'TrW');
  trGrant(f, 'W-Jun', 'Jun', { translation: 'TrW' }, 132, 'TrW');
  trGrant(f, 'W-Quill', 'Quill', { translation: 'TrW' }, 133, 'TrW');
  trOffer(f, 'D-W-Lib', 'Library', 140, { translation: 'TrW' });
  trAccept(f, 'D-W-Lib', 'Library', 141);
  trOffer(f, 'D-W-Branch', 'Branch', 142, { translation: 'TrW' });

  // 另一译本 TrOther 由 Branch 签收，许可独立
  registerTr(f, { id: 'TrOther', translators: ['Fern'], title: 'O' }, 144, 'TrOther');
  trGrant(f, 'O-Lark', 'Lark', { translation: 'TrOther' }, 145, 'TrOther');
  trGrant(f, 'O-Jun', 'Jun', { translation: 'TrOther' }, 146, 'TrOther');
  trGrant(f, 'O-Fern', 'Fern', { translation: 'TrOther' }, 147, 'TrOther');
  trOffer(f, 'D-Other-Branch', 'Branch', 149, { translation: 'TrOther' });
  trAccept(f, 'D-Other-Branch', 'Branch', 150);

  const revoked = f.op<{ affected: string[] }>('revokeTranslationGrant', 'Lark', 225,
    { id: 'W-Lark', reason: '撤回 en/public-catalog/Local 后续译制许可' });
  assert.deepEqual(revoked.affected.sort(), ['D-W-Branch', 'D-W-Lib']);
  assert.deepEqual(
    f.state.translationDeposits.filter(d => d.translation === 'TrW').map(d => [d.id, d.status]).sort(),
    [['D-W-Branch', 'blocked'], ['D-W-Lib', 'recalled']]);

  const view = translationCustodyView(f.state, 'Library', 'D-W-Lib');
  assert.equal(view.confirmationPending, true);
  assert.equal(view.remainsInUse, false);
  const larkGap = view.access.gaps.find(g => g.party === 'Lark')!;
  assert.equal(larkGap.language, 'en');
  assert.equal(larkGap.use, 'public-catalog');
  assert.equal(larkGap.region, 'Local');
  assert.deepEqual(larkGap.missing, { starts: 225, ends: 250 });

  // 原稿与另一译本按各自许可继续使用
  assert.equal(f.state.deposits.find(d => d.id === 'DepositOne')!.status, 'accepted');
  assert.equal(f.state.translationDeposits.find(d => d.id === 'D-Other-Branch')!.status, 'accepted');

  // 未签收的 blocked 事项不能确认撤回
  fails(() => f.op('acknowledgeTranslationRecall', 'Branch', 226,
    { id: 'D-W-Branch', checksum: digest, note: '确认' }), 'wrong-state');
  const reply = f.op('acknowledgeTranslationRecall', 'Library', 227,
    { id: 'D-W-Lib', checksum: digest, note: '已停止提供该译本' });
  const retry = f.op('acknowledgeTranslationRecall', 'Library', 228,
    { id: 'D-W-Lib', checksum: digest, note: '重复确认' });
  assert.deepEqual(retry, reply);

  // 补齐 Lark 的缺失区间，也不能自动恢复已停用/已阻断事项
  trGrant(f, 'W-Lark-Fix', 'Lark', { translation: 'TrW', starts: 225, ends: 250 }, 230, 'TrW');
  const later = translationCustodyView(f.state, 'Library', 'D-W-Lib');
  assert.equal(later.access.complete, true);
  assert.equal(later.remainsInUse, false);
  assert.equal(f.state.translationDeposits.find(d => d.id === 'D-W-Lib')!.status, 'recalled');
  assert.equal(f.state.translationDeposits.find(d => d.id === 'D-W-Branch')!.status, 'blocked');
  fails(() => trAccept(f, 'D-W-Lib', 'Library', 231), 'deposit-closed');
  fails(() => trAccept(f, 'D-W-Branch', 'Branch', 232), 'deposit-closed');

  // 馆员查询能区分曾经有效的签收与当前停用馆藏
  const libraryList = translationLibraryView(f.state, 'Library');
  const item = libraryList.find(d => d.id === 'D-W-Lib')!;
  assert.equal(item.everAccepted, true);
  assert.equal(item.active, false);
  assert.equal(item.status, 'recalled');
});

test('被替换的旧版不会因补许可自动恢复，本馆已收新版后旧版不能再签收', t => {
  const g = desk();
  t.after(() => g.close());
  winner(g);
  registerTr(g, { translators: ['Quill'] }, 100, 'TrR');
  grantAllParties(g, 'TrR', 1, ['Lark', 'Jun', 'Quill'], 101);
  trOffer(g, 'D-R1', 'Library', 110, { translation: 'TrR' });
  trAccept(g, 'D-R1', 'Library', 120);

  registerTr(g, { id: 'TrR', previous: 1, translators: ['Quill'], checksum: MATERIAL_V2, note: '勘误' }, 130);
  grantAllParties(g, 'TrR', 2, ['Lark', 'Jun', 'Quill'], 131);
  trOffer(g, 'D-R2', 'Library', 136, { translation: 'TrR', version: 2, checksum: MATERIAL_V2 });
  trAccept(g, 'D-R2', 'Library', 140, MATERIAL_V2);
  assert.equal(g.state.translationDeposits.find(d => d.id === 'D-R1')!.status, 'superseded');

  // 事后补充旧版许可，旧版状态不变
  trGrant(g, 'R-Lark-Extra', 'Lark', { translation: 'TrR', version: 1, starts: 160, ends: 250 }, 150, 'TrR', 1);
  assert.equal(g.state.translationDeposits.find(d => d.id === 'D-R1')!.status, 'superseded');
  fails(() => trAccept(g, 'D-R1', 'Library', 151), 'deposit-closed');

  // 对旧版发起一笔全新邀约：可以创建，但签收时因本馆已有更新版而被拒
  trOffer(g, 'D-R1b', 'Library', 152, { translation: 'TrR', version: 1 });
  assert.equal(g.state.translationDeposits.find(d => d.id === 'D-R1b')!.status, 'offered');
  fails(() => trAccept(g, 'D-R1b', 'Library', 153), 'version-replaced');
  assert.equal(g.state.translationDeposits.find(d => d.id === 'D-R1b')!.status, 'offered');
  assert.equal(g.state.translationDeposits.find(d => d.id === 'D-R2')!.status, 'accepted');
});

test('译本离线凭单保留来源、人员、摘要与许可覆盖，篡改即核验失败且撤回不改写凭单', t => {
  const f = desk();
  t.after(() => f.close());
  winner(f);
  registerTr(f, { id: 'TrP', translators: ['Quill'], summary: '凭单专用译稿摘要' }, 100, 'TrP');
  trGrant(f, 'P-Lark', 'Lark', { translation: 'TrP' }, 101, 'TrP');
  trGrant(f, 'P-Jun', 'Jun', { translation: 'TrP' }, 102, 'TrP');
  trGrant(f, 'P-Quill', 'Quill', { translation: 'TrP' }, 103, 'TrP');
  trOffer(f, 'D-P', 'Library', 110, { translation: 'TrP' });
  const receipt = trAccept(f, 'D-P', 'Library', 120);

  const proof = translationProof(f.state, 'Library', 'D-P');
  assert.equal(verifyTranslationPackage(proof).valid, true);
  assert.deepEqual(proof.receipt, receipt);
  assert.equal(proof.schema, 2);
  assert.equal(proof.kind, 'translation');
  assert.equal(proof.permit.translation, 'TrP');
  assert.equal(proof.permit.translationVersion, 1);
  assert.equal(proof.permit.work, 'ManuscriptA');
  assert.equal(proof.permit.version, 1);
  assert.deepEqual(proof.permit.authors, ['Jun', 'Lark']);
  assert.deepEqual(proof.permit.translators, ['Quill']);
  assert.equal(proof.permit.summary, '凭单专用译稿摘要');
  assert.equal(proof.permit.checksum, MATERIAL_V1);
  assert.ok(proof.grants.every((grant: Inputs) => grant.id && grant.party));

  // 撤回后重新导出的历史凭单与签收当时一致
  f.op('revokeTranslationGrant', 'Lark', 170, { id: 'P-Lark', reason: '停止' });
  assert.equal(f.state.translationDeposits.find(d => d.id === 'D-P')!.status, 'recalled');
  assert.deepEqual(translationProof(f.state, 'Library', 'D-P'), proof);

  // 篡改一份许可区间并重算摘要：哈希自洽但覆盖核验失败
  const { digest: _digest, ...body } = structuredClone(proof) as typeof proof & { digest: string };
  const target = body.grants.find((g: Inputs) => g.id === 'P-Lark') as Inputs;
  target.starts = 170;
  const forged = verifyTranslationPackage({ ...body, digest: fingerprint(body) });
  assert.equal(forged.packageHash, true);
  assert.equal(forged.links, true);
  assert.equal(forged.valid, false);
  assert.deepEqual(forged.gaps.map(g => [g.party, g.starts, g.ends]), [['Lark', 160, 170]]);
});

test('既有操作名携带译本编号时路由到译本流程，HTTP 与 CLI 均能核验译本凭单', async t => {
  const fixture = desk();
  winner(fixture);
  registerTr(fixture, { id: 'TrRoute', translators: ['Quill'] }, 100, 'TrRoute');
  // 复用 registerGrant / accept / revokeGrant 旧操作名
  fixture.op('registerGrant', 'Lark', 101, {
    id: 'R-Lark', translation: 'TrRoute', version: 1, ...EN_CATALOG,
  });
  fixture.op('registerGrant', 'Jun', 102, {
    id: 'R-Jun', translation: 'TrRoute', version: 1, ...EN_CATALOG,
  });
  fixture.op('registerGrant', 'Quill', 103, {
    id: 'R-Quill', translation: 'TrRoute', version: 1, ...EN_CATALOG,
  });
  fixture.op('offer', 'Editor', 110, {
    id: 'D-Route', translation: 'TrRoute', version: 1, storage: 'Library', checksum: MATERIAL_V1,
  });
  const receipt = fixture.op<AcceptReceipt>('accept', 'Library', 120, { id: 'D-Route', checksum: MATERIAL_V1 });
  assert.equal(receipt.deposit, 'D-Route');
  assert.equal(fixture.state.translationDeposits[0].status, 'accepted');

  const server = application(fixture.store, error => assert.fail(String(error)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise<void>(done => server.close(() => done()));
    fixture.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;

  const proof = translationProof(fixture.state, 'Library', 'D-Route');
  const checked = await fetch(origin + '/verify', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(proof),
  });
  assert.equal(checked.status, 200);
  assert.equal((await checked.json() as { valid: boolean; kind: string }).valid, true);
  const checkedDirect = await fetch(origin + '/verify-translation', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(proof),
  });
  assert.equal((await checkedDirect.json() as { valid: boolean }).valid, true);

  const list = await fetch(origin + '/translation-deposits', { headers: { 'x-desk-actor': 'Library' } });
  assert.equal(list.status, 200);
  const rows = await list.json() as { id: string; status: string }[];
  assert.deepEqual(rows.map(r => [r.id, r.status]), [['D-Route', 'accepted']]);

  const usage = await fetch(origin + '/translations/usage', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-desk-actor': 'Editor' },
    body: JSON.stringify({ translation: 'TrRoute', version: 1 }),
  });
  assert.equal(usage.status, 200);
  assert.equal((await usage.json() as { complete: boolean }).complete, true);

  // CLI verify 自动识别译本凭单
  const dir = mkdtempSync(join(tmpdir(), 'pq-translation-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'proof.json');
  writeFileSync(file, JSON.stringify(proof));
  const cli = spawnSync(process.execPath, ['dist/src/local.js', 'verify', file], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /"valid":true/);
  const tampered = structuredClone(proof) as typeof proof;
  (tampered.grants[0] as Inputs).ends = 240;
  writeFileSync(file, JSON.stringify({ ...tampered, digest: fingerprint({ ...tampered, digest: undefined }) }));
  const bad = spawnSync(process.execPath, ['dist/src/local.js', 'verify', file], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
});

test('译本台账持久化后回执、状态与重放摘要一致', t => {
  const dir = mkdtempSync(join(tmpdir(), 'pq-translation-durable-'));
  const file = join(dir, 'translations.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = desk(file);
  winner(f);
  registerTr(f, { id: 'TrDur', translators: ['Quill'] }, 100, 'TrDur');
  trGrant(f, 'D-Lark', 'Lark', { translation: 'TrDur' }, 101, 'TrDur');
  trGrant(f, 'D-Jun', 'Jun', { translation: 'TrDur' }, 102, 'TrDur');
  trGrant(f, 'D-Quill', 'Quill', { translation: 'TrDur' }, 103, 'TrDur');
  trOffer(f, 'D-Dur', 'Library', 110, { translation: 'TrDur' });
  trAccept(f, 'D-Dur', 'Library', 120);
  const checkpoint = f.state;
  f.close();

  const reopened = new Store(file, samplePolicy);
  try {
    assert.deepEqual(reopened.snapshot(), checkpoint);
    const revision = reopened.snapshot().revision;
    const replay = reopened.replay('Editor', revision);
    assert.equal(replay.translations, 1);
    assert.equal(replay.translationDeposits, 1);
    assert.equal(reopened.snapshot().translationDeposits[0].status, 'accepted');
  } finally {
    reopened.close();
  }
});
