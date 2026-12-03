import { fields, seedRecords } from '../domain/records'
import { controls } from '../domain/controls'
import { readState, writeState } from './storage'
import { evaluate } from '../domain/analysis'
import { validateFields } from './validation'
import { parseHandoffText } from '../domain/handoff/protocol'
import {
  applyPackage,
  applyReceipt,
  issuePackage,
  registerLines,
  validateDrafts,
  type HandoffImportReport,
} from '../domain/handoff/engine'
import type { LineDraft, SignerInfo, InstructionPackage } from '../domain/handoff/types'
import type { Item, Parameters, Role, Snapshot, State } from './types'

export type HandoffIssueResult = { ok: true; pkg: InstructionPackage } | { ok: false; error: string }

function normalizeState(data: State | undefined): State {
  if (!data) {
    return { items: structuredClone(seedRecords), runs: [], handoffs: [], role: 'operator', orders: [], receipts: [] }
  }
  return {
    ...data,
    items: Array.isArray(data.items) ? data.items : structuredClone(seedRecords),
    runs: Array.isArray(data.runs) ? data.runs : [],
    handoffs: Array.isArray(data.handoffs) ? data.handoffs : [],
    orders: Array.isArray(data.orders) ? data.orders : [],
    receipts: Array.isArray(data.receipts) ? data.receipts : [],
    role: ['operator', 'reviewer', 'reader'].includes(data.role) ? data.role : 'operator',
  }
}

function signerFor(role: Role): SignerInfo {
  if (role === 'reviewer') return { name: '微烛藏室·灯务复核员（签发端）', role }
  if (role === 'reader') return { name: '访客（只读）', role }
  return { name: '微烛藏室·灯务录入员（签发端）', role }
}

function executorFor(role: Role): SignerInfo {
  if (role === 'reviewer') return { name: '微烛藏室·灯务复核员（执行端）', role }
  if (role === 'reader') return { name: '访客（只读）', role }
  return { name: '微烛藏室·灯务执行员（执行端）', role }
}

export function createWorkspace() {
  let current: State = normalizeState(readState())
  const observers = new Set<() => void>()

  function commit(next: State) {
    const error = writeState(next)
    if (!error) {
      current = next
      for (const refresh of observers) refresh()
    }
    return error
  }

  return {
    state: () => current,
    subscribe(refresh: () => void) {
      observers.add(refresh)
      return () => { observers.delete(refresh) }
    },
    role(role: Role) { return commit({ ...current, role }) },
    save(source: Item) {
      if (current.role !== 'operator') return '当前身份仅可查看原始记录。'
      const item = { ...source, name: source.name.trim(), group: source.group.trim(), values: { ...source.values } }
      if (!item.name || !item.group) return '请填写记录名称和分组。'
      const error = validateFields(fields, item.values)
      if (error) return error
      if (!item.id) return commit({ ...current, items: [...current.items, { ...item, id: crypto.randomUUID() }] })
      return commit({ ...current, items: current.items.map(existing => existing.id === item.id ? item : existing) })
    },
    remove(id: string) {
      if (current.role !== 'operator') return '当前身份仅可查看原始记录。'
      return commit({ ...current, items: current.items.filter(item => item.id !== id) })
    },
    run(parameters: Parameters, scenario: string, selected: string[]) {
      if (current.role === 'reader') return '访客仅可查看已有结论。'
      const items = current.items.filter(item => selected.includes(item.id))
      if (!items.length) return '请至少选择一条记录。'
      const error = validateFields(controls, parameters)
      if (error) return error
      try {
        const run: Snapshot = {
          id: crypto.randomUUID(),
          at: new Date().toISOString(),
          scenario,
          parameters: { ...parameters },
          inputs: items.map(item => item.name + ' · ' + item.id),
          result: evaluate(items, parameters),
        }
        return commit({ ...current, runs: [run, ...current.runs] })
      } catch {
        return '演算未完成，请检查当前输入和参数。'
      }
    },
    sign(runId: string, note: string) {
      if (current.role !== 'reviewer') return '请切换到复核员后签发。'
      if (!note.trim()) return '请填写交接说明。'
      if (!current.runs.some(run => run.id === runId)) return '这份演算记录已经不存在。'
      if (current.handoffs.some(handoff => handoff.runId === runId)) return '这份记录已签发。'
      const handoffs = [{ runId, at: new Date().toISOString(), note: note.trim() }, ...current.handoffs]
      return commit({ ...current, handoffs })
    },

    // ── 灯务离线交接：换件指令与执行回执 ──────────────────────────────

    /** 签发（或改版签发）一个换件指令系列版本；成功返回新包，失败返回中文错误。 */
    issueHandoff(input: {
      seriesId?: string
      seriesTitle: string
      title: string
      note: string
      lines: LineDraft[]
      basedOnRunId?: string
    }): HandoffIssueResult {
      if (current.role === 'reader') return { ok: false, error: '访客身份只能查看交接内容，不能签发换件指令。' }
      const draftError = validateDrafts(input.lines)
      if (draftError) return { ok: false, error: draftError }
      const seriesId = input.seriesId?.trim() || undefined
      const base = seriesId
        ? current.orders.filter(pkg => pkg.seriesId === seriesId).sort((a, b) => a.version - b.version).at(-1)
        : undefined
      if (seriesId && !base) return { ok: false, error: '找不到该指令系列的上一版，请在系列页签中选择「新建系列」。' }
      const pkg = issuePackage({
        seriesId,
        seriesTitle: input.seriesTitle,
        title: input.title,
        note: input.note,
        lines: input.lines,
        basedOnRunId: input.basedOnRunId,
        base,
        signer: signerFor(current.role),
      })
      const error = commit({ ...current, orders: [pkg, ...current.orders] })
      if (error) return { ok: false, error }
      return { ok: true, pkg }
    },

    /** 导入交接文件文本（指令/回执/ bundle 均可），返回逐信封的处理报告。 */
    importHandoffText(fileName: string, text: string): HandoffImportReport {
      const report: HandoffImportReport = {
        fileName,
        packages: [],
        receipts: [],
        errors: [],
        totals: { packageAdded: 0, packageDuplicate: 0, oldArchived: 0, receiptAdded: 0, receiptDuplicate: 0 },
      }
      if (current.role === 'reader') {
        report.fatal = '访客身份为只读，不能导入交接文件；请切换到录入员或复核员。'
        return report
      }
      let parsed
      try {
        parsed = parseHandoffText(text)
      } catch (error) {
        report.fatal = error instanceof Error ? error.message : '交接文件无法解析。'
        return report
      }
      report.errors.push(...parsed.errors)

      let store = { packages: current.orders, receipts: current.receipts }
      for (const envelope of parsed.envelopes) {
        if (envelope.kind === 'instruction') {
          const result = applyPackage(store, envelope)
          store = result.store
          report.packages.push(result.outcome)
        } else {
          const result = applyReceipt(store, envelope)
          store = result.store
          report.receipts.push(result.outcome)
        }
      }
      report.totals = {
        packageAdded: report.packages.filter(item => item.status === 'current').length,
        packageDuplicate: report.packages.filter(item => item.status === 'duplicate').length,
        oldArchived: report.packages.filter(item => item.status === 'archived-old').length,
        receiptAdded: report.receipts.filter(item => item.status === 'added').length,
        receiptDuplicate: report.receipts.filter(item => item.status === 'duplicate').length,
      }
      const error = commit({ ...current, orders: store.packages, receipts: store.receipts })
      if (error) report.errors.push(error)
      return report
    },

    /** 对现行指令包中指定条目登记执行回执；已存在同修订回执的条目自动跳过。 */
    executeHandoffLines(seriesId: string, packageId: string, lineIds: string[]): string {
      if (current.role === 'reader') return '访客身份不能登记执行回执。'
      const pkg = current.orders.find(item => item.packageId === packageId && item.seriesId === seriesId)
      if (!pkg) return '找不到对应的指令版本，请重新导入换件指令文件。'
      const lines = pkg.lines.filter(line => lineIds.includes(line.lineId))
      if (!lines.length) return '没有需要登记的条目。'
      const result = registerLines({ packages: current.orders, receipts: current.receipts }, pkg, lines, executorFor(current.role))
      if (!result.created.length) return ''
      return commit({ ...current, receipts: result.store.receipts })
    },
  }
}

export const workspace = createWorkspace()
