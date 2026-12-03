import type { Concern } from './incidents.js';

export type Role = 'author' | 'reviewer' | 'editor' | 'library' | 'translator';
export type Category = 'novel' | 'short';
export type Language = 'zh' | 'en' | 'es';
export type Use = 'reading-room' | 'public-catalog';

export interface Actor {
  id: string;
  role: Role;
  affiliation: string;
  languages: Language[];
  categories: Category[];
  load: number;
}

export interface Policy {
  id: string;
  intakeUntil: number;
  reviewUntil: number;
  decisionUntil: number;
  panelSize: number;
  minimumScores: number;
  qualifyingScore: number;
  criteria: Criterion[];
  slots: Record<Category, number>;
  demand: Requirement[];
  actors: Actor[];
}

export interface Criterion {
  id: string;
  weight: number;
}

export interface Requirement {
  language: Language;
  use: Use;
  region: string;
  starts: number;
  ends: number;
}

export interface Contestant {
  id: string;
  version: number;
  owner: string;
  authors: string[];
  title: string;
  anonymousText: string;
  language: Language;
  category: Category;
  exclusions: string[];
  submittedAt: number;
  withdrawnAt?: number;
}

export interface Assignment {
  alias: string;
  work: string;
  version: number;
  reviewer: string;
  assignedAt: number;
  due: number;
  ended?: number;
  terminal?: 'scored' | 'recused' | 'replaced' | 'withdrawn';
}

export interface Ballot {
  alias: string;
  panel: string;
  work: string;
  version: number;
  reviewer: string;
  scores: Record<string, number>;
  note: string;
  at: number;
}

export interface Panel {
  id: string;
  work: string;
  version: number;
  assignments: Assignment[];
  createdAt: number;
  recused: string[];
}

export interface Ranked {
  work: string;
  version: number;
  category: Category;
  complete: number;
  score: number | null;
  rubric: Record<string, number>;
  result: 'selected' | 'reserve' | 'below-threshold' | 'incomplete' | 'withdrawn' | 'ineligible';
  order: number | null;
}

export interface Decision {
  id: string;
  at: number;
  rows: Ranked[];
  digest: string;
}

export interface Grant extends Requirement {
  id: string;
  work: string;
  version: number;
  author: string;
  at: number;
  withdrawnAt?: number;
}

export interface Deposit {
  id: string;
  decision: string;
  work: string;
  version: number;
  storage: string;
  checksum: string;
  grantIds: string[];
  status: 'offered' | 'accepted' | 'blocked' | 'recalled';
  offeredAt: number;
  acceptedAt?: number;
  changedAt: number;
  reason?: string;
}

/**
 * 译本的一个版本：version 1 为初译，version >= 2 为勘误版本。
 * 每个版本都固定指向某一入选原稿版本（sourceVersion）和冻结决议（decision），
 * 并记录该版的译者名单与译稿材料摘要。
 */
export interface Translation {
  id: string;
  version: number;
  previous: number;
  work: string;
  sourceVersion: number;
  decision: string;
  language: Language;
  title: string;
  translators: string[];
  summary: string;
  checksum: string;
  text?: string;
  note?: string;
  registeredBy: string;
  registeredAt: number;
}

/**
 * 译本许可：由入选原稿作者或该版译者本人登记，覆盖译入语、目标用途、地区与时间半开区间。
 * 许可按译本版本登记；同一人可登记多段相邻区间，区间拼接由核对函数计算。
 */
export interface TranslationGrant extends Requirement {
  id: string;
  translation: string;
  version: number;
  work: string;
  sourceVersion: number;
  party: string;
  kind: 'author' | 'translator';
  at: number;
  withdrawnAt?: number;
  reason?: string;
}

export type TranslationDepositStatus =
  | 'offered'      // 已向目标馆发出译本入藏邀约，待核对签收
  | 'accepted'     // 本馆已签收该译本版本，当前在藏使用
  | 'blocked'      // 邀约阶段授权失去覆盖，无法签收
  | 'recalled'     // 已签收后授权撤回，已停用待馆方确认
  | 'superseded';  // 本馆已明确接收更新的勘误版本，此旧版被替换（历史签收仍可核对）

/** 译本入藏事项：一家馆对一个译本版本的一次办理；同馆新版签收时旧版转为 superseded。 */
export interface TranslationDeposit {
  id: string;
  translation: string;
  version: number;
  work: string;
  sourceVersion: number;
  decision: string;
  storage: string;
  language: Language;
  title: string;
  checksum: string;
  summary: string;
  scopes: Requirement[];
  grantIds: string[];
  status: TranslationDepositStatus;
  offeredAt: number;
  acceptedAt?: number;
  changedAt: number;
  replaces?: string;
  supersededBy?: string;
  reason?: string;
}

export interface Announcement {
  id: string;
  decision: string;
  at: number;
  selected: { work: string; version: number; title: string; category: Category }[];
  digest: string;
}

export interface Event {
  number: number;
  at: number;
  actor: string;
  type: string;
  work?: string;
  data?: unknown;
}

export interface InboxItem {
  number: number;
  to: string;
  at: number;
  type: string;
  ref: string;
  readAt?: number;
}

export interface Desk {
  policy: Policy;
  revision: number;
  now: number;
  serial: number;
  works: Contestant[];
  concerns: Concern[];
  panels: Panel[];
  ballots: Ballot[];
  grants: Grant[];
  decisions: Decision[];
  deposits: Deposit[];
  translations: Translation[];
  translationGrants: TranslationGrant[];
  translationDeposits: TranslationDeposit[];
  announcements: Announcement[];
  events: Event[];
  inbox: InboxItem[];
}

export const roles: Role[] = ['author', 'reviewer', 'editor', 'library', 'translator'];
export const coreRoles: Role[] = ['author', 'reviewer', 'editor', 'library'];
export const categories: Category[] = ['novel', 'short'];
export const languages: Language[] = ['zh', 'en', 'es'];
export const uses: Use[] = ['reading-room', 'public-catalog'];
export const timeLimit = 1_000_000_000;

export class DeskError extends Error {
  constructor(public readonly key: string, explanation: string, public readonly status = 422) {
    super(explanation);
    this.name = 'DeskError';
  }
}

export function rule(condition: unknown, key: string, explanation: string, status = 422): asserts condition {
  if (!condition) throw new DeskError(key, explanation, status);
}

export function sorted(a: string, b: string) { return a < b ? -1 : a > b ? 1 : 0; }

export function startDesk(policy: Policy): Desk {
  return {
    policy, revision: 0, now: 0, serial: 0,
    works: [], concerns: [], panels: [], ballots: [], grants: [], decisions: [], deposits: [],
    translations: [], translationGrants: [], translationDeposits: [],
    announcements: [], events: [], inbox: [],
  };
}

/** 兼容早期台账快照：补齐译本环节的集合，不改变已校验的指纹。 */
export function hydrateDesk(data: Desk): Desk {
  data.translations ??= [];
  data.translationGrants ??= [];
  data.translationDeposits ??= [];
  return data;
}

export function actor(state: Desk, id: string, role?: Role) {
  const row = state.policy.actors.find(item => item.id === id);
  rule(row && (!role || row.role === role), 'not-authorized', '身份或职责不允许此操作', 403);
  return row;
}

export function version(state: Desk, id: string, revision: number) {
  const row = state.works.find(item => item.id === id && item.version === revision);
  rule(row, 'missing-work', '找不到此稿件版本', 404);
  return row;
}

export function latest(state: Desk, id: string) {
  return state.works.findLast(item => item.id === id);
}

export function translationVersion(state: Desk, id: string, revision: number) {
  const row = state.translations.find(item => item.id === id && item.version === revision);
  rule(row, 'missing-translation', '找不到该译本版本', 404);
  return row;
}

export function latestTranslation(state: Desk, id: string) {
  return state.translations.findLast(item => item.id === id);
}

export function panelFor(state: Desk, work: Contestant) {
  return state.panels.find(item => item.work === work.id && item.version === work.version);
}

export function event(state: Desk, by: string, type: string, data?: unknown, work?: string) {
  state.events.push({
    number: state.events.length + 1, at: state.now, actor: by, type, work, data,
  });
}

export function notify(state: Desk, to: string, type: string, ref: string) {
  state.inbox.push({ number: state.inbox.length + 1,to,at: state.now,type,ref });
}

export function award(state: Desk, id: string) {
  const value = state.decisions.find(row => row.id === id);
  rule(value, 'missing-decision', '找不到该评选决议', 404);
  return value;
}
