import { canonicalJson, hmacSha256Hex, timingSafeEqualHex } from './crypto'
import {
  BUNDLE_KIND,
  HANDOFF_FORMAT,
  HANDOFF_FORMAT_VERSION,
  HANDOFF_SEAL_KEY,
  HandoffFormatError,
  INSTRUCTION_KIND,
  RECEIPT_KIND,
  type ExecutionReceipt,
  type HandoffBundle,
  type HandoffEnvelope,
  type InstructionPackage,
} from './types'

/** 为不带 seal 的信封负载加盖离线封签，返回带 seal 的新对象。 */
export function sealEnvelope<T extends object>(payload: T): T & { seal: string } {
  const seal = hmacSha256Hex(HANDOFF_SEAL_KEY, canonicalJson(payload))
  return { ...payload, seal }
}

/** 校验信封封签与基本结构；通过后返回类型收窄的信封。 */
export function verifyEnvelope(value: unknown): HandoffEnvelope {
  if (typeof value !== 'object' || value === null) throw new HandoffFormatError('文件内容不是有效的交接信封。')
  const envelope = value as Record<string, unknown>
  if (envelope.format !== HANDOFF_FORMAT) throw new HandoffFormatError('缺少灯务交接协议标识，可能不是本系统导出的交接文件。')
  if (envelope.formatVersion !== HANDOFF_FORMAT_VERSION) throw new HandoffFormatError('交接文件协议版本不受支持。')
  if (typeof envelope.seal !== 'string' || !envelope.seal) throw new HandoffFormatError('交接文件没有封签，无法确认已签。')

  const { seal, ...payload } = envelope
  const expected = hmacSha256Hex(HANDOFF_SEAL_KEY, canonicalJson(payload))
  if (!timingSafeEqualHex(seal as string, expected)) {
    throw new HandoffFormatError('封签校验失败：文件内容可能已被改动或来自其他站点。')
  }

  if (envelope.kind === INSTRUCTION_KIND) return assertInstruction(envelope)
  if (envelope.kind === RECEIPT_KIND) return assertReceipt(envelope)
  throw new HandoffFormatError(`不认识的交接类型「${String(envelope.kind)}」。`)
}

function assertInstruction(envelope: Record<string, unknown>): InstructionPackage {
  requireString(envelope, 'packageId', '指令包 ID')
  requireString(envelope, 'seriesId', '指令系列 ID')
  requireString(envelope, 'seriesTitle', '指令系列名称')
  requireNumber(envelope, 'version', '指令版本')
  requireString(envelope, 'issuedAt', '签发时间')
  if (!isSigner(envelope.signer)) throw new HandoffFormatError('指令缺少签发方信息。')
  if (!Array.isArray(envelope.lines) || envelope.lines.length === 0) throw new HandoffFormatError('换件指令没有任何条目。')
  envelope.lines.forEach((rawLine, index) => {
    if (typeof rawLine !== 'object' || rawLine === null) throw new HandoffFormatError(`第 ${index + 1} 条换件条目格式不正确。`)
    const line = rawLine as Record<string, unknown>
    requireString(line, 'lineId', `第 ${index + 1} 条条目 ID`)
    requireNumber(line, 'rev', `第 ${index + 1} 条条目修订号`)
    requireString(line, 'contentHash', `第 ${index + 1} 条条目内容哈希`)
    for (const key of ['caseName', 'originalId', 'originalName', 'window', 'action', 'copyName', 'detail'] as const) {
      if (typeof line[key] !== 'string') throw new HandoffFormatError(`第 ${index + 1} 条条目缺少字段「${key}」。`)
    }
  })
  return envelope as unknown as InstructionPackage
}

function assertReceipt(envelope: Record<string, unknown>): ExecutionReceipt {
  requireString(envelope, 'receiptId', '回执 ID')
  requireString(envelope, 'seriesId', '指令系列 ID')
  requireString(envelope, 'packageId', '指令包 ID')
  requireNumber(envelope, 'version', '指令版本')
  requireString(envelope, 'lineId', '条目 ID')
  requireNumber(envelope, 'lineRev', '条目修订号')
  requireString(envelope, 'executedAt', '执行时间')
  if (!isSigner(envelope.executor)) throw new HandoffFormatError('回执缺少执行方信息。')
  return envelope as unknown as ExecutionReceipt
}

function requireString(record: Record<string, unknown>, key: string, label: string) {
  if (typeof record[key] !== 'string' || !(record[key] as string).trim()) throw new HandoffFormatError(`交接信封缺少${label}。`)
}

function requireNumber(record: Record<string, unknown>, key: string, label: string) {
  if (typeof record[key] !== 'number' || !Number.isFinite(record[key])) throw new HandoffFormatError(`交接信封缺少${label}。`)
}

function isSigner(value: unknown): boolean {
  return typeof value === 'object' && value !== null && typeof (value as Record<string, unknown>).name === 'string'
}

export interface ParsedHandoffFile {
  envelopes: HandoffEnvelope[]
  /** 单个信封/条目校验失败的中文原因；合法信封仍会导入。 */
  errors: string[]
}

/**
 * 解析交接文件文本。接受：
 * - 单个指令/回执信封；
 * - handoff-bundle 容器（envelopes 或 items）；
 * - 信封数组。
 */
export function parseHandoffText(text: string): ParsedHandoffFile {
  let root: unknown
  try {
    root = JSON.parse(text)
  } catch {
    throw new HandoffFormatError('文件不是有效的 JSON，请选择本系统导出的交接 .json 文件。')
  }

  const candidates: unknown[] = collectCandidates(root)
  if (candidates.length === 0) {
    throw new HandoffFormatError('文件中没有找到换件指令或执行回执。')
  }

  const envelopes: HandoffEnvelope[] = []
  const errors: string[] = []
  candidates.forEach((candidate, index) => {
    try {
      envelopes.push(verifyEnvelope(candidate))
    } catch (error) {
      const reason = error instanceof HandoffFormatError ? error.message : '信封校验失败。'
      errors.push(`第 ${index + 1} 份内容未接收：${reason}`)
    }
  })
  if (envelopes.length === 0) throw new HandoffFormatError(errors[0] ?? '交接文件中的信封均未通过校验。')
  return { envelopes, errors }
}

function collectCandidates(root: unknown): unknown[] {
  if (Array.isArray(root)) return root
  if (typeof root !== 'object' || root === null) return []
  const record = root as Record<string, unknown>
  if (record.kind === INSTRUCTION_KIND || record.kind === RECEIPT_KIND) return [root]
  if (record.kind === BUNDLE_KIND || Array.isArray(record.envelopes) || Array.isArray(record.items)) {
    const list = Array.isArray(record.envelopes) ? record.envelopes : record.items
    return Array.isArray(list) ? list : []
  }
  return []
}

/** 把多条回执打包成一个可导出的回执文件。 */
export function buildReceiptBundle(receipts: ExecutionReceipt[]): HandoffBundle {
  return {
    format: HANDOFF_FORMAT,
    formatVersion: HANDOFF_FORMAT_VERSION,
    kind: BUNDLE_KIND,
    createdAt: new Date().toISOString(),
    envelopes: [...receipts].sort((a, b) => a.executedAt.localeCompare(b.executedAt) || a.receiptId.localeCompare(b.receiptId)),
  }
}

/** 导出文件名（去除文件系统不友好字符）。 */
export function safeFileName(value: string): string {
  return value.replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'handoff'
}
