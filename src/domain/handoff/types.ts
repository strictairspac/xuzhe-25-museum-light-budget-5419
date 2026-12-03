/**
 * 灯务组两台电脑离线交接协议（weizhu-lamp-handoff v1）。
 *
 * 一次交接包含两类自签封信封：
 * - InstructionPackage（换件指令）：一个指令系列的某个单调版本，内含若干稳定
 *   lineId 的换件条目，每条带只增不减的 lineRev 修订号；
 * - ExecutionReceipt（执行回执）：针对某一「系列 + 条目 + 条目修订号」的执行
 *   凭证，回执自身的 receiptId 是导入幂等键。
 *
 * 文件可以是单个信封，也可以是 handoff-bundle 数组容器。
 */

export const HANDOFF_FORMAT = 'weizhu-lamp-handoff'
export const HANDOFF_FORMAT_VERSION = 1
export const INSTRUCTION_KIND = 'instruction'
export const RECEIPT_KIND = 'receipt'
export const BUNDLE_KIND = 'handoff-bundle'

/** 离线完整性封签密钥：同一套站点构建内置，仅用于防拷贝篡改，不是身份认证。 */
export const HANDOFF_SEAL_KEY = 'weizhu-candela/lamp-handoff/offline-seal/v1'

export type HandoffRole = 'operator' | 'reviewer' | 'reader'

export interface SignerInfo {
  /** 签发/执行方显示名称，如「微烛藏室·灯务复核员」。 */
  name: string
  /** 演示身份 operator / reviewer / reader。 */
  role: HandoffRole | string
}

/** 换件条目的可编辑内容；contentHash 只覆盖这部分。 */
export interface LineContent {
  /** 展柜，如 北柜 / 东柜。 */
  caseName: string
  /** 借展原件编号，如 L-201。 */
  originalId: string
  /** 借展原件名称。 */
  originalName: string
  /** 建议展日窗口，如「第 1–7 日」。 */
  window: string
  /** 换件动作，如「原件上柜陈列」「复制件顶替」。 */
  action: string
  /** 复制件标识/名称。 */
  copyName: string
  /** 指令说明。 */
  detail: string
}

export interface InstructionLine extends LineContent {
  /** 跨版本稳定的条目身份；同一换件任务在各版中保持不变。 */
  lineId: string
  /** 条目修订号：内容相对紧邻上一版变化时 +1，从未改动则沿用。 */
  rev: number
  /** 包内展示顺序，从 1 开始。 */
  order: number
  /** LineContent 的规范化 SHA-256，用于判断内容是否变化。 */
  contentHash: string
}

export interface InstructionPackage {
  format: typeof HANDOFF_FORMAT
  formatVersion: number
  kind: typeof INSTRUCTION_KIND
  /** 每个指令版本一个新的包 ID（幂等去重键之一）。 */
  packageId: string
  /** 指令系列 ID：同一组换件指令的历次改版共享。 */
  seriesId: string
  seriesTitle: string
  /** 系列内单调版本号，从 1 开始；乱序到达时以它判定新旧。 */
  version: number
  /** 来源演算快照 ID（可追溯到曝光排班结果）。 */
  basedOnRunId?: string
  title: string
  note: string
  issuedAt: string
  signer: SignerInfo
  lines: InstructionLine[]
  /** 除 seal 外全部字段的 HMAC-SHA256。 */
  seal: string
}

export interface ExecutionReceipt {
  format: typeof HANDOFF_FORMAT
  formatVersion: number
  kind: typeof RECEIPT_KIND
  /** 回执唯一 ID；重复导入同一回执靠它去重，支持中断重试。 */
  receiptId: string
  seriesId: string
  /** 执行时所依据的指令包 ID（出处凭证）。 */
  packageId: string
  /** 执行时指令包的系列版本号。 */
  version: number
  /** 被执行的稳定条目 ID。 */
  lineId: string
  /** 被执行的精确条目修订号；回执只对该修订有效。 */
  lineRev: number
  /** 执行时条目内容哈希（留痕，便于核对改回原样的情况）。 */
  lineContentHash: string
  executor: SignerInfo
  executedAt: string
  note: string
  seal: string
}

export interface HandoffBundle {
  format: typeof HANDOFF_FORMAT
  formatVersion: number
  kind: typeof BUNDLE_KIND
  createdAt: string
  envelopes: Array<InstructionPackage | ExecutionReceipt>
}

export type HandoffEnvelope = InstructionPackage | ExecutionReceipt

/** 页面编辑器使用的条目草稿；lineId 留空表示全新条目。 */
export type LineDraft = LineContent & { lineId?: string }

export class HandoffFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HandoffFormatError'
  }
}

export function newId(prefix: string): string {
  const uuid = globalThis.crypto?.randomUUID?.()
  if (uuid) return `${prefix}-${uuid}`
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function nowIso(): string {
  return new Date().toISOString()
}

export function shortId(id: string, length = 8): string {
  const raw = id.includes('-') ? id.split('-').slice(-1)[0] : id
  return raw.slice(0, length) || id.slice(0, length)
}

export function makeSeriesId(): string {
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase() + Date.now().toString(36).slice(-4).toUpperCase()
  return `HJ-${suffix}`
}
