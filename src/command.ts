import { actor, rule, timeLimit } from './model.js';
import type { Desk } from './model.js';
import { id, integer, object, restrict } from './input.js';
import type { Inputs } from './input.js';
import { submit, withdraw } from './intake.js';
import { cast, fillPanel, recuse } from './panels.js';
import { announce, freeze } from './awards.js';
import { registerGrant, revokeGrant } from './rights.js';
import { accept, offer } from './deposits.js';

import { raiseConcern, concludeConcern } from './incidents.js';
import { applyAllocation } from './allocation.js';
import { acknowledgeRecall } from './transfer.js';
import {
  acceptTranslation, acknowledgeTranslationRecall, offerTranslation,
  registerTranslation, registerTranslationGrant, revokeTranslationGrant,
} from './translation.js';

export interface Command {
  action: string;
  actor: string;
  key: string;
  at: number;
  data: Inputs;
}

export function command(raw: unknown): Command {
  const input = object(raw, 'command');
  restrict(input, ['action', 'actor', 'key', 'at', 'data'], 'command');
  return {
    action: id(input.action, 'action'), actor: id(input.actor, 'actor'),
    key: id(input.key, 'key'), at: integer(input.at, 'at', 0, timeLimit),
    data: object(input.data, 'data'),
  };
}

function readInbox(state: Desk, by: string, data: Inputs) {
  restrict(data, ['number'], 'read');
  const inbox = state.inbox[integer(data.number, 'number', 1, Number.MAX_SAFE_INTEGER) - 1];
  rule(inbox?.to === by, 'missing-notice', '找不到该通知', 404);
  inbox.readAt ??= state.now;
  return inbox;
}

function hasTranslationRef(data: Inputs) {
  return data.translation !== undefined || data.translationId !== undefined;
}

/** 旧操作名携带译本来源字段时，路由到译本许可登记。 */
function grantRoute(state: Desk, by: string, data: Inputs) {
  if (hasTranslationRef(data)) return registerTranslationGrant(state, by, data);
  return registerGrant(state, by, data);
}

/** 撤回许可时按编号归属区分原稿授权与译本许可；原稿编号优先，保持旧操作语义。 */
function revokeRoute(state: Desk, by: string, data: Inputs) {
  const key = data.id;
  if (typeof key === 'string' &&
      !state.grants.some(row => row.id === key && row.author === by) &&
      state.translationGrants.some(row => row.id === key && row.party === by)) {
    return revokeTranslationGrant(state, by, data);
  }
  return revokeGrant(state, by, data);
}

/** 入藏邀约携带译本来源时走译本办理；否则保持原稿流程。 */
function offerRoute(state: Desk, by: string, data: Inputs) {
  if (hasTranslationRef(data)) return offerTranslation(state, by, data);
  return offer(state, by, data);
}

/** 签收按入藏编号所在集合路由，兼容统一的 accept 操作名。 */
function acceptRoute(state: Desk, by: string, data: Inputs) {
  const key = data.id;
  const translationDeposit = typeof key === 'string'
    ? state.translationDeposits.find(row => row.id === key) : undefined;
  const originalDeposit = typeof key === 'string'
    ? state.deposits.find(row => row.id === key) : undefined;
  if (translationDeposit && (!originalDeposit || translationDeposit.storage === by)) {
    return acceptTranslation(state, by, data);
  }
  return accept(state, by, data);
}

/** 撤回确认按事项编号所在集合路由。 */
function recallRoute(state: Desk, by: string, data: Inputs) {
  const key = data.id;
  if (typeof key === 'string' && state.translationDeposits.some(row => row.id === key)) {
    return acknowledgeTranslationRecall(state, by, data);
  }
  return acknowledgeRecall(state, by, data);
}

type Handler = (state: Desk, actor: string, data: Inputs, secret: string) => unknown;
const actions: Record<string, Handler> = {
  submit, withdraw, fillPanel, cast, recuse, freeze, announce,
  registerGrant: grantRoute, revokeGrant: revokeRoute,
  offer: offerRoute, accept: acceptRoute, acknowledgeRecall: recallRoute,
  applyAllocation, raiseConcern, concludeConcern, acknowledge: readInbox,
  // 译本环节的规范操作名
  registerTranslation,
  registerTranslationGrant,
  revokeTranslationGrant,
  offerTranslation,
  acceptTranslation,
  acknowledgeTranslationRecall,
  // 命名别名，便于不同入口与离线日志复用
  registerTranslationVersion: registerTranslation,
  registerTranslationRevision: registerTranslation,
  addTranslation: registerTranslation,
  submitTranslation: registerTranslation,
  registerErratum: registerTranslation,
  registerErrata: registerTranslation,
  registerCorrection: registerTranslation,
  correctTranslation: registerTranslation,
  registerTranslationRight: registerTranslationGrant,
  registerTranslationLicense: registerTranslationGrant,
  registerTranslationAuthorization: registerTranslationGrant,
  registerTranslatorGrant: registerTranslationGrant,
  grantTranslation: registerTranslationGrant,
  revokeTranslationRight: revokeTranslationGrant,
  revokeTranslationLicense: revokeTranslationGrant,
  revokeTranslationAuthorization: revokeTranslationGrant,
  revokeTranslation: revokeTranslationGrant,
  offerTranslationDeposit: offerTranslation,
  createTranslationOffer: offerTranslation,
  translationOffer: offerTranslation,
  acceptTranslationDeposit: acceptTranslation,
  translationAccept: acceptTranslation,
  acknowledgeTranslation: acknowledgeTranslationRecall,
  confirmTranslationRecall: acknowledgeTranslationRecall,
  confirmTranslation: acknowledgeTranslationRecall,
  tick(state, by, data) {
    actor(state, by, 'editor');
    restrict(data, [], 'tick');
    return { at: state.now };
  },
};

export function execute(state: Desk, input: Command, secret: string) {
  actor(state, input.actor);
  rule(input.at >= state.now, 'clock-regression', '操作时间早于工作台最后一笔办理', 409);
  rule(Object.hasOwn(actions, input.action), 'unknown-action', '未知操作', 400);
  state.now = input.at;
  const result = actions[input.action](state, input.actor, input.data, secret);
  state.revision++;
  return { revision: state.revision, at: state.now, action: input.action, result };
}
