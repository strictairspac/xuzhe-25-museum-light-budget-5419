/**
 * 灯务离线交接的纯逻辑内核：版本链、乱序接收、条目修订沿用、回执幂等与匹配。
 *
 * 关键不变量（对应交接要求）：
 * 1. 指令系列以单调 version 定新旧；晚到的旧包只归档、不顶替当前新版，新版到手即可执行。
 * 2. 条目身份 lineId 跨版稳定；内容相对紧邻上一版未变则沿用同一 rev（原回执继续有效）；
 *    内容一变 rev 加一；即使之后改回与旧版相同的文字，rev 仍是新号，必须重新确认。
 * 3. 回执以 receiptId 去重，中断重试不会重复登记；执行登记以 (seriesId,lineId,lineRev)
 *    为目标，同一修订已有回执时不重复生成。
 * 4. 回执只对精确的条目修订有效：旧回执归入旧指令版本的执行记录，不能把已变更条目的
 *    当前版本标成已完成；签发端始终可查询每个旧版本的记录。
 */

import { sha256Hex, canonicalJson } from './crypto'
import { sealEnvelope } from './protocol'
import {
  newId,
  nowIso,
  type ExecutionReceipt,
  type InstructionLine,
  type InstructionPackage,
  type LineContent,
  type LineDraft,
  type SignerInfo,
} from './types'

export interface HandoffStoreData {
  packages: InstructionPackage[]
  receipts: ExecutionReceipt[]
}

export function emptyHandoffStore(): HandoffStoreData {
  return { packages: [], receipts: [] }
}

export function hashLineContent(content: LineContent): string {
  return sha256Hex(canonicalJson(content))
}

export function lineContentOf(line: InstructionLine): LineContent {
  return {
    caseName: line.caseName,
    originalId: line.originalId,
    originalName: line.originalName,
    window: line.window,
    action: line.action,
    copyName: line.copyName,
    detail: line.detail,
  }
}

/** 校验编辑器草稿；返回第一条中文错误，空字符串表示通过。 */
export function validateDrafts(drafts: LineDraft[]): string {
  if (!drafts.length) return '请至少添加一条换件指令条目。'
  for (let i = 0; i < drafts.length; i += 1) {
    const draft = drafts[i]
    const label = `第 ${i + 1} 条`
    if (!draft.caseName.trim()) return `${label}请填写展柜。`
    if (!draft.originalName.trim()) return `${label}请填写借展原件名称。`
    if (!draft.window.trim()) return `${label}请填写展日窗口。`
    if (!draft.action.trim()) return `${label}请选择或填写换件动作。`
    if (!draft.copyName.trim()) return `${label}请填写复制件标识。`
  }
  return ''
}

/**
 * 把草稿落成正式条目。rev 只与「紧邻上一版同 lineId 条目」比较：
 * 内容哈希相同 → 沿用 rev；不同 → rev + 1（全新条目 rev=1）。
 */
export function buildLine(draft: LineDraft, order: number, previous?: InstructionLine): InstructionLine {
  const content: LineContent = {
    caseName: draft.caseName.trim(),
    originalId: draft.originalId.trim(),
    originalName: draft.originalName.trim(),
    window: draft.window.trim(),
    action: draft.action.trim(),
    copyName: draft.copyName.trim(),
    detail: draft.detail.trim(),
  }
  const contentHash = hashLineContent(content)
  const unchanged = Boolean(previous && previous.contentHash === contentHash)
  const rev = unchanged ? previous!.rev : previous ? previous.rev + 1 : 1
  return {
    ...content,
    lineId: draft.lineId && draft.lineId.trim() ? draft.lineId.trim() : (previous?.lineId ?? newId('line')),
    rev,
    order,
    contentHash,
  }
}

export interface IssuePackageInput {
  seriesId?: string
  seriesTitle: string
  title: string
  note: string
  signer: SignerInfo
  lines: LineDraft[]
  /** 来源演算快照 ID（首次签发时带入，后续版本沿用上一版）。 */
  basedOnRunId?: string
  /** 签发端本机该系列的最新版本（改版链的紧邻前驱）；新建系列时省略。 */
  base?: InstructionPackage
  now?: string
  packageId?: string
}

export function issuePackage(input: IssuePackageInput): InstructionPackage {
  const seriesId = input.seriesId?.trim() || newId('series').replace('series-', 'HJ-').slice(0, 14)
  const version = input.base ? input.base.version + 1 : 1
  const basedOnRunId = input.basedOnRunId ?? input.base?.basedOnRunId
  const lines = input.lines.map((draft, index) => {
    const previous = input.base?.lines.find((line) => line.lineId === (draft.lineId?.trim() || ''))
    return buildLine(draft, index + 1, previous)
  })
  const payload = {
    format: 'weizhu-lamp-handoff' as const,
    formatVersion: 1 as const,
    kind: 'instruction' as const,
    packageId: input.packageId ?? newId('pkg'),
    seriesId,
    seriesTitle: input.seriesTitle.trim() || input.title.trim() || seriesId,
    version,
    ...(basedOnRunId ? { basedOnRunId } : {}),
    title: input.title.trim() || `${input.seriesTitle.trim() || '换件指令'} · 第 ${version} 版`,
    note: input.note.trim(),
    issuedAt: input.now ?? nowIso(),
    signer: input.signer,
    lines,
  }
  return sealEnvelope(payload)
}

/** 系列内按版本升序（同版本按签发时间、包 ID 兜底）。 */
export function packagesOfSeries(store: HandoffStoreData, seriesId: string): InstructionPackage[] {
  return store.packages
    .filter((pkg) => pkg.seriesId === seriesId)
    .sort((a, b) => a.version - b.version || a.issuedAt.localeCompare(b.issuedAt) || a.packageId.localeCompare(b.packageId))
}

export function currentPackageOfSeries(store: HandoffStoreData, seriesId: string): InstructionPackage | undefined {
  const list = packagesOfSeries(store, seriesId)
  return list[list.length - 1]
}

export interface SeriesSummary {
  seriesId: string
  seriesTitle: string
  packageCount: number
  currentVersion: number
  latestAt: string
  hasReceipts: boolean
}

export function seriesSummaries(store: HandoffStoreData): SeriesSummary[] {
  const bySeries = new Map<string, InstructionPackage[]>()
  for (const pkg of store.packages) {
    const list = bySeries.get(pkg.seriesId) ?? []
    list.push(pkg)
    bySeries.set(pkg.seriesId, list)
  }
  return [...bySeries.entries()]
    .map(([seriesId, packages]) => {
      const sorted = [...packages].sort((a, b) => a.version - b.version || a.issuedAt.localeCompare(b.issuedAt))
      const current = sorted[sorted.length - 1]
      return {
        seriesId,
        seriesTitle: current.seriesTitle,
        packageCount: packages.length,
        currentVersion: current.version,
        latestAt: current.issuedAt,
        hasReceipts: store.receipts.some((receipt) => receipt.seriesId === seriesId),
      }
    })
    .sort((a, b) => b.latestAt.localeCompare(a.latestAt) || a.seriesId.localeCompare(b.seriesId))
}

export type PackageImportStatus = 'current' | 'archived-old' | 'duplicate'

export interface PackageImportOutcome {
  package: InstructionPackage
  status: PackageImportStatus
  /** 导入后该系列的现行版本号。 */
  currentVersion: number
  message: string
}

/** 接收一个指令包：去重、归档旧版、让最高版本成为现行版。 */
export function applyPackage(store: HandoffStoreData, pkg: InstructionPackage): { store: HandoffStoreData; outcome: PackageImportOutcome } {
  const existing = store.packages.find((item) => item.packageId === pkg.packageId)
  if (existing) {
    const current = currentPackageOfSeries(store, pkg.seriesId)
    return {
      store,
      outcome: {
        package: existing,
        status: 'duplicate',
        currentVersion: current?.version ?? pkg.version,
        message: `指令「${pkg.seriesTitle}」v${pkg.version}（${short(pkg.packageId)}）此前已接收，重复文件未重复入账。`,
      },
    }
  }

  const packages = [...store.packages, pkg]
  const nextStore: HandoffStoreData = { ...store, packages }
  const current = currentPackageOfSeries(nextStore, pkg.seriesId)!
  const isCurrent = current.packageId === pkg.packageId

  if (isCurrent) {
    return {
      store: nextStore,
      outcome: {
        package: pkg,
        status: 'current',
        currentVersion: pkg.version,
        message: `已接收新版换件指令「${pkg.seriesTitle}」v${pkg.version}（${pkg.lines.length} 条），新版即刻生效、可以执行。`,
      },
    }
  }

  return {
    store: nextStore,
    outcome: {
      package: pkg,
      status: 'archived-old',
      currentVersion: current.version,
      message: `迟到的旧版指令 v${pkg.version} 已归档留痕；该系列现行版本为 v${current.version}，旧版不会顶替新版。`,
    },
  }
}

export type ReceiptImportStatus = 'added' | 'duplicate'

export interface ReceiptImportOutcome {
  receipt: ExecutionReceipt
  status: ReceiptImportStatus
  match: ReceiptMatchInfo
  message: string
}

/** 接收一条回执：按 receiptId 幂等去重，并分类它与指令版本的对应关系。 */
export function applyReceipt(store: HandoffStoreData, receipt: ExecutionReceipt): { store: HandoffStoreData; outcome: ReceiptImportOutcome } {
  const match = classifyReceipt(store, receipt)
  const existing = store.receipts.find((item) => item.receiptId === receipt.receiptId)
  if (existing) {
    return {
      store,
      outcome: {
        receipt: existing,
        status: 'duplicate',
        match: classifyReceipt(store, existing),
        message: `回执 ${short(receipt.receiptId)} 已经收下，重试时跳过，未重复登记。`,
      },
    }
  }
  const nextStore: HandoffStoreData = { ...store, receipts: [...store.receipts, receipt] }
  return {
    store: nextStore,
    outcome: {
      receipt,
      status: 'added',
      match,
      message: `已登记执行回执 ${short(receipt.receiptId)}：${receipt.seriesId} · 条目 ${short(receipt.lineId, 6)} r${receipt.lineRev}。`,
    },
  }
}

export function makeReceipt(args: {
  pkg: InstructionPackage
  line: InstructionLine
  executor: SignerInfo
  note?: string
  now?: string
  receiptId?: string
}): ExecutionReceipt {
  const payload = {
    format: 'weizhu-lamp-handoff' as const,
    formatVersion: 1 as const,
    kind: 'receipt' as const,
    receiptId: args.receiptId ?? newId('rcpt'),
    seriesId: args.pkg.seriesId,
    packageId: args.pkg.packageId,
    version: args.pkg.version,
    lineId: args.line.lineId,
    lineRev: args.line.rev,
    lineContentHash: args.line.contentHash,
    executor: args.executor,
    executedAt: args.now ?? nowIso(),
    note: args.note ?? '',
  }
  return sealEnvelope(payload)
}

/** 找到针对某条目精确修订的全部回执（按执行时间升序）。 */
export function matchingReceipts(store: HandoffStoreData, seriesId: string, lineId: string, lineRev: number): ExecutionReceipt[] {
  return store.receipts
    .filter((receipt) => receipt.seriesId === seriesId && receipt.lineId === lineId && receipt.lineRev === lineRev)
    .sort((a, b) => a.executedAt.localeCompare(b.executedAt) || a.receiptId.localeCompare(b.receiptId))
}

export interface LineCompletion {
  done: boolean
  receipt?: ExecutionReceipt
  /** 生效回执出自更早的指令包，但该条目修订在当前版未变 → 原回执沿用。 */
  carried: boolean
}

export function lineCompletion(store: HandoffStoreData, pkg: InstructionPackage, line: InstructionLine): LineCompletion {
  const receipts = matchingReceipts(store, pkg.seriesId, line.lineId, line.rev)
  const receipt = receipts[0]
  if (!receipt) return { done: false, carried: false }
  return { done: true, receipt, carried: receipt.packageId !== pkg.packageId }
}

/** 为当前包所有尚未回执的条目登记执行回执（同一修订已有回执则跳过）。 */
export function registerLines(
  store: HandoffStoreData,
  pkg: InstructionPackage,
  lines: InstructionLine[],
  executor: SignerInfo,
  now?: string,
): { store: HandoffStoreData; created: ExecutionReceipt[] } {
  const created: ExecutionReceipt[] = []
  let receipts = store.receipts
  for (const line of lines) {
    const already = matchingReceipts({ ...store, receipts }, pkg.seriesId, line.lineId, line.rev).length > 0
    if (already) continue
    const receipt = makeReceipt({ pkg, line, executor, now })
    created.push(receipt)
    receipts = [...receipts, receipt]
  }
  return { store: { ...store, receipts }, created }
}

export type ReceiptScope = 'current' | 'history' | 'unknown'

export interface ReceiptMatchInfo {
  scope: ReceiptScope
  /** 回执所对应的条目（在某版本包中找到的精确修订行）。 */
  line?: InstructionLine
  /** 该精确修订所在的、版本最高的指令包。 */
  targetPackage?: InstructionPackage
  /** 系列现行包。 */
  currentPackage?: InstructionPackage
  /** 面向页面的中文判定说明。 */
  label: string
  /** 是否属于「迟到旧回执不能标完成」需要提示的情形。 */
  staleAgainstCurrent: boolean
}

export function classifyReceipt(store: HandoffStoreData, receipt: ExecutionReceipt): ReceiptMatchInfo {
  const seriesPackages = packagesOfSeries(store, receipt.seriesId)
  const currentPackage = seriesPackages[seriesPackages.length - 1]
  const currentLine = currentPackage?.lines.find((line) => line.lineId === receipt.lineId)

  if (currentPackage && currentLine && currentLine.rev === receipt.lineRev) {
    const carried = receipt.packageId !== currentPackage.packageId
    return {
      scope: 'current',
      line: currentLine,
      targetPackage: currentPackage,
      currentPackage,
      staleAgainstCurrent: false,
      label: carried
        ? `对应现行 v${currentPackage.version} 的条目 r${receipt.lineRev}（改版未动，原回执沿用）`
        : `对应现行 v${currentPackage.version} 的条目 r${receipt.lineRev}，已完成`,
    }
  }

  const containing = seriesPackages
    .filter((pkg) => pkg.lines.some((line) => line.lineId === receipt.lineId && line.rev === receipt.lineRev))
    .sort((a, b) => b.version - a.version)
  const targetPackage =
    containing.find((pkg) => pkg.packageId === receipt.packageId) ?? containing[0]
  const line = targetPackage?.lines.find((item) => item.lineId === receipt.lineId && item.rev === receipt.lineRev)

  if (targetPackage && line) {
    const currentRev = currentLine?.rev
    const changed = Boolean(currentLine && currentRev !== receipt.lineRev)
    return {
      scope: 'history',
      line,
      targetPackage,
      currentPackage,
      staleAgainstCurrent: changed,
      label: changed
        ? `旧回执对应 v${targetPackage.version}「${line.originalName}」r${receipt.lineRev}；现行 v${currentPackage?.version ?? '?'} 该条目已是 r${currentRev}，旧回执只入旧指令记录，不标当前完成`
        : `归入旧版 v${targetPackage.version} 的执行记录`,
    }
  }

  return {
    scope: 'unknown',
    currentPackage,
    staleAgainstCurrent: false,
    label: '回执在本机找不到对应系列与条目修订，已留存待核',
  }
}

/**
 * 检测当前版某条目是否「内容曾改走、又改回同一内容」：
 * 存在更早的不同修订号但 contentHash 相同的行。
 */
export function revertedToEarlierContent(store: HandoffStoreData, pkg: InstructionPackage, line: InstructionLine): boolean {
  if (line.rev <= 1) return false
  return packagesOfSeries(store, pkg.seriesId).some((older) =>
    older.version < pkg.version &&
    older.lines.some((candidate) => candidate.lineId === line.lineId && candidate.rev !== line.rev && candidate.contentHash === line.contentHash),
  )
}

export interface SeriesProgress {
  total: number
  done: number
  pendingLines: Array<{ line: InstructionLine; completion: LineCompletion }>
}

/** 一次文件导入的完整处理报告，供页面逐条反馈与重试提示。 */
export interface HandoffImportReport {
  fileName: string
  packages: PackageImportOutcome[]
  receipts: ReceiptImportOutcome[]
  errors: string[]
  fatal?: string
  totals: {
    packageAdded: number
    packageDuplicate: number
    oldArchived: number
    receiptAdded: number
    receiptDuplicate: number
  }
}

export function seriesProgress(store: HandoffStoreData, pkg: InstructionPackage): SeriesProgress {
  const pendingLines: SeriesProgress['pendingLines'] = []
  let done = 0
  for (const line of pkg.lines) {
    const completion = lineCompletion(store, pkg, line)
    if (completion.done) done += 1
    else pendingLines.push({ line, completion })
  }
  return { total: pkg.lines.length, done, pendingLines }
}

function short(id: string, length = 8): string {
  const tail = id.includes('-') ? id.split('-').slice(-1)[0] : id
  return tail.slice(0, length) || id.slice(0, length)
}

/** 从一次曝光演算快照生成换件条目草稿（按分析结论里的展日窗口）。 */
export function draftsFromRun(run: {
  id: string
  scenario: string
  result: { findings: Array<{ id: string; title: string; detail: string; value: string }> }
}, items: Array<{ id: string; name: string; values: Record<string, unknown> }>): LineDraft[] {
  const objects = items
    .filter((item) => item.values.kind === '藏品')
    .sort((a, b) => Number(b.values.priority ?? 0) - Number(a.values.priority ?? 0) || a.id.localeCompare(b.id))
  const drafts: LineDraft[] = []
  for (const item of objects) {
    const finding = run.result.findings.find((row) => row.id === item.id)
    const detail = finding?.detail ?? ''
    const windowMatch = detail.match(/第\s*(\d+)\s*[–\-—]\s*(\d+)\s*日/)
    const ratioMatch = finding?.value.match(/(\d+)\s*\/\s*(\d+)\s*日/)
    const allotment = ratioMatch ? Number(ratioMatch[1]) : 0
    const desired = ratioMatch ? Number(ratioMatch[2]) : 0
    const place = String(item.values.case ?? '展柜')
    const window = windowMatch ? `第 ${windowMatch[1]}–${windowMatch[2]} 日` : allotment > 0 ? `共 ${allotment} 个展日` : '暂用复制件'
    const reduced = desired > 0 && allotment < desired
    drafts.push({
      lineId: newId('line'),
      caseName: place,
      originalId: item.id,
      originalName: item.name,
      window,
      action: reduced ? '原件限展，余日复制件顶替' : '原件按建议展日上柜',
      copyName: `${item.name}·备换复制件`,
      detail: `${detail || `按${run.scenario}演算排期。`}${reduced ? ` 需求 ${desired} 日仅排 ${allotment} 日，缺口以复制件补位。` : ' 灯务按表换件并复核照度。'}`,
    })
  }
  return drafts
}

/** 无演算结果时的示例清单（对应预置北柜三份借展原件与常规档排期）。 */
export function sampleDrafts(): LineDraft[] {
  return [
    {
      lineId: 'line-demo-l201',
      caseName: '北柜',
      originalId: 'L-201',
      originalName: '夏汛船班簿·蓝印页',
      window: '第 1–7 日',
      action: '原件按建议展日上柜',
      copyName: '夏汛船班簿·蓝印页·复制件 A',
      detail: '协议上限 11000 lx·h，已用 6400；常规档北柜日用剂量内可排 7 日，首周优先原件。',
    },
    {
      lineId: 'line-demo-l205',
      caseName: '北柜',
      originalId: 'L-205',
      originalName: '东汊手绘航线',
      window: '第 8–12 日',
      action: '原件按建议展日上柜',
      copyName: '东汊手绘航线·复制件 B',
      detail: '协议上限 8200 lx·h，已用 4000；彩色页显示桥线，复制件已备。',
    },
    {
      lineId: 'line-demo-l208',
      caseName: '北柜',
      originalId: 'L-208',
      originalName: '新埠便笺·黄票',
      window: '第 13–16 日',
      action: '原件限展，余日复制件顶替',
      copyName: '新埠便笺·黄票·复制件 C',
      detail: '协议上限 6000 lx·h，已用 3500；额度偏紧，建议先排 4 日原件，其余展日陈列复制件。',
    },
  ]
}
