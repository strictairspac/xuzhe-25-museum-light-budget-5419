<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useWorkspace, workspace } from '../../store'
import { rowTime } from '../../core/workspace'
import { downloadJsonFile } from '../../core/handoffFiles'
import { currentPackageOfSeries, draftsFromRun, sampleDrafts, validateDrafts } from '../../domain/handoff/engine'
import { newId, type InstructionPackage, type LineDraft } from '../../domain/handoff/types'

export type ComposerMode = { kind: 'new' } | { kind: 'series'; seriesId: string }

const props = defineProps<{ mode: ComposerMode }>()
const emit = defineEmits<{ issued: [pkg: InstructionPackage] }>()

const app = useWorkspace()
const seriesTitle = ref('河湾拾页·换件指令')
const orderTitle = ref('')
const note = ref('')
const rows = ref<LineDraft[]>([])
const error = ref('')
const success = ref('')
const lastPkg = ref<InstructionPackage | null>(null)
const runId = ref('')

const runs = computed(() => app.state.runs)
const runChoice = computed({
  get: () => runId.value || app.state.runs[0]?.id || '',
  set: (value: string) => { runId.value = value },
})

const storeData = computed(() => ({ packages: app.state.orders, receipts: app.state.receipts }))
const basePackage = computed<InstructionPackage | undefined>(() =>
  props.mode.kind === 'series' ? currentPackageOfSeries(storeData.value, props.mode.seriesId) : undefined,
)
const isRevision = computed(() => Boolean(basePackage.value))
const readerLocked = computed(() => app.state.role === 'reader')
const roleLabel = computed(() => app.state.role === 'reviewer' ? '复核员' : app.state.role === 'operator' ? '录入员' : '访客')

function loadPackage(pkg: InstructionPackage) {
  seriesTitle.value = pkg.seriesTitle
  orderTitle.value = pkg.title
  note.value = pkg.note
  rows.value = pkg.lines.map((line) => ({
    lineId: line.lineId,
    caseName: line.caseName,
    originalId: line.originalId,
    originalName: line.originalName,
    window: line.window,
    action: line.action,
    copyName: line.copyName,
    detail: line.detail,
  }))
  error.value = ''
}

function resetNew() {
  seriesTitle.value = '河湾拾页·换件指令'
  orderTitle.value = ''
  note.value = ''
  rows.value = []
  error.value = ''
  success.value = ''
  lastPkg.value = null
}

watch(
  () => `${props.mode.kind}:${props.mode.kind === 'series' ? props.mode.seriesId : ''}`,
  () => {
    if (props.mode.kind === 'series') {
      const pkg = currentPackageOfSeries(storeData.value, props.mode.seriesId)
      if (pkg) loadPackage(pkg)
    } else {
      resetNew()
    }
  },
  { immediate: true },
)

watch(runs, (list) => {
  if (!runId.value && list[0]) runId.value = list[0].id
}, { immediate: true })

/** 预览当前草稿相对紧邻上一版的修订结果（与 engine.buildLine 同规则）。 */
function preview(row: LineDraft): { rev: number; tone: 'good' | 'warn' | 'neutral'; text: string } {
  const previous = basePackage.value?.lines.find((line) => line.lineId === row.lineId?.trim())
  if (!previous) return { rev: 1, tone: 'neutral', text: '新条目 · r1' }
  const same =
    previous.caseName === row.caseName.trim() &&
    previous.originalId === row.originalId.trim() &&
    previous.originalName === row.originalName.trim() &&
    previous.window === row.window.trim() &&
    previous.action === row.action.trim() &&
    previous.copyName === row.copyName.trim() &&
    previous.detail === row.detail.trim()
  if (same) return { rev: previous.rev, tone: 'good', text: `未改动 · 沿用 r${previous.rev} 回执` }
  return { rev: previous.rev + 1, tone: 'warn', text: `已修改 · 将生成 r${previous.rev + 1}（旧回执不再适用）` }
}

function addRow() {
  rows.value.push({
    lineId: newId('line'),
    caseName: '北柜',
    originalId: '',
    originalName: '',
    window: '',
    action: '原件按建议展日上柜',
    copyName: '',
    detail: '',
  })
}

function removeRow(index: number) {
  rows.value = rows.value.filter((_, i) => i !== index)
}

function fillSample() {
  rows.value = sampleDrafts()
  error.value = ''
  success.value = '已填入北柜三份借展原件的示例换件清单，可直接签发或逐条修改。'
}

function fillFromRun() {
  const run = app.state.runs.find((item) => item.id === runChoice.value) ?? app.state.runs[0]
  if (!run) {
    error.value = '还没有曝光演算结果，请先到「曝光排班」完成一次计算，或使用示例清单。'
    return
  }
  const drafts = draftsFromRun(run, app.state.items)
  if (!drafts.length) {
    error.value = '当前记录中没有「藏品」类条目，无法生成换件清单。'
    return
  }
  rows.value = drafts
  if (props.mode.kind === 'new') seriesTitle.value = `${run.scenario}·借展换件指令`
  error.value = ''
  success.value = `已按「${run.scenario}」演算结论生成 ${drafts.length} 条换件条目，请核对展日窗口。`
}

function switchToReviewer() {
  workspace.role('reviewer')
}

function exportPkg(pkg: InstructionPackage) {
  downloadJsonFile(`换件指令-${pkg.seriesId}-v${pkg.version}.json`, pkg)
}

function issue(andExport: boolean) {
  error.value = ''
  success.value = ''
  const draftError = validateDrafts(rows.value)
  if (draftError) {
    error.value = draftError
    return
  }
  if (!seriesTitle.value.trim()) {
    error.value = '请填写指令系列名称。'
    return
  }
  const result = workspace.issueHandoff({
    seriesId: props.mode.kind === 'series' ? props.mode.seriesId : undefined,
    seriesTitle: seriesTitle.value,
    title: orderTitle.value,
    note: note.value,
    lines: rows.value,
    basedOnRunId: runs.value.find((run) => run.id === runChoice.value)?.id,
  })
  if (!result.ok) {
    error.value = result.error
    return
  }
  const pkg = result.pkg
  lastPkg.value = pkg
  loadPackage(pkg)
  emit('issued', pkg)
  success.value = isRevision.value
    ? `改版 v${pkg.version} 已签发：未改动条目沿用原回执，发生变化的条目启用新修订号。`
    : `指令系列 ${pkg.seriesId} 的 v${pkg.version} 已签发并加盖离线封签。`
  if (andExport) exportPkg(pkg)
}

function exportLast() {
  if (lastPkg.value) exportPkg(lastPkg.value)
}
</script>

<template>
  <section class="panel ho-composer" data-testid="composer-panel">
    <div class="ho-panel-head">
      <div>
        <h2>签发端 · 换件指令</h2>
        <p class="ho-sub">{{ isRevision ? `改版签发：当前基线为 v${basePackage?.version}，条目标识跨版稳定。` : '整理本次换件条目，签发后导出带封签的指令文件交给执行端。' }}</p>
      </div>
      <StatusPill :tone="readerLocked ? 'neutral' : 'good'">{{ readerLocked ? '访客只读' : `当前身份：${roleLabel}` }}</StatusPill>
    </div>

    <p v-if="app.state.role === 'operator'" class="ho-role-tip" data-testid="composer-role-hint">
      演示身份为录入员，可签发交接指令；正式演练可
      <button type="button" class="ho-inline-btn" data-testid="switch-reviewer" @click="switchToReviewer">切换为复核员</button>
      后再签发，签发署名会相应记录。
    </p>
    <p v-if="readerLocked" class="feedback" role="alert">访客身份为只读，请在顶部「演示身份」切换为录入员或复核员后签发。</p>

    <div class="form-grid">
      <label class="field">
        <span>指令系列名称</span>
        <input v-model="seriesTitle" data-testid="series-title" aria-label="指令系列名称" placeholder="例如：河湾拾页·北柜换件" />
      </label>
      <label class="field">
        <span>本版标题<small>留空则自动按版本生成</small></span>
        <input v-model="orderTitle" data-testid="order-title" aria-label="本版标题" placeholder="例如：北柜三份原件首周换件（第二版）" />
      </label>
      <label class="field">
        <span>交接说明</span>
        <textarea v-model="note" rows="2" data-testid="order-note" aria-label="交接说明" placeholder="换件时点、复制件位置、复核要求等"></textarea>
      </label>
    </div>

    <div class="ho-draft-tools">
      <label v-if="runs.length" class="ho-run-pick">
        <span>按演算生成</span>
        <select v-model="runChoice" data-testid="run-picker" aria-label="选择演算快照">
          <option v-for="run in runs" :key="run.id" :value="run.id">{{ run.scenario }} · {{ rowTime(run.at) }}</option>
        </select>
      </label>
      <AppButton class="small-button" data-testid="fill-from-run" :disabled="readerLocked" @click="fillFromRun">按演算结果生成清单</AppButton>
      <AppButton class="small-button" data-testid="fill-sample" :disabled="readerLocked" @click="fillSample">填入示例清单</AppButton>
      <AppButton class="small-button" data-testid="add-line" :disabled="readerLocked" @click="addRow">＋ 添加换件条目</AppButton>
    </div>

    <div class="ho-draft-lines" data-testid="draft-lines">
      <article v-for="(row, index) in rows" :key="row.lineId ?? `new-${index}`" class="ho-draft-line" data-testid="draft-line" :data-line-id="row.lineId || ''">
        <header class="ho-draft-line-head">
          <strong>条目 {{ index + 1 }}</strong>
          <StatusPill :tone="preview(row).tone" :data-testid="`draft-rev-${index}`">{{ preview(row).text }}</StatusPill>
          <AppButton class="small-button ho-remove" data-testid="remove-line" :disabled="readerLocked" @click="removeRow(index)">删除</AppButton>
        </header>
        <div class="ho-draft-grid">
          <label class="field"><span>展柜</span>
            <input v-model="row.caseName" data-testid="draft-case" aria-label="展柜" placeholder="北柜 / 东柜" :disabled="readerLocked" />
          </label>
          <label class="field"><span>原件编号</span>
            <input v-model="row.originalId" data-testid="draft-original-id" aria-label="原件编号" placeholder="L-201" :disabled="readerLocked" />
          </label>
          <label class="field ho-wide"><span>借展原件名称</span>
            <input v-model="row.originalName" data-testid="draft-original-name" aria-label="借展原件名称" placeholder="夏汛船班簿·蓝印页" :disabled="readerLocked" />
          </label>
          <label class="field"><span>展日窗口</span>
            <input v-model="row.window" data-testid="draft-window" aria-label="展日窗口" placeholder="第 1–7 日" :disabled="readerLocked" />
          </label>
          <label class="field"><span>换件动作</span>
            <input v-model="row.action" data-testid="draft-action" aria-label="换件动作" placeholder="原件上柜 / 复制件顶替" :disabled="readerLocked" />
          </label>
          <label class="field ho-wide"><span>复制件标识</span>
            <input v-model="row.copyName" data-testid="draft-copy" aria-label="复制件标识" placeholder="原件名·复制件 A" :disabled="readerLocked" />
          </label>
          <label class="field ho-wide"><span>指令说明</span>
            <textarea v-model="row.detail" rows="2" data-testid="draft-detail" aria-label="指令说明" :disabled="readerLocked"></textarea>
          </label>
        </div>
      </article>
      <p v-if="!rows.length" class="ho-empty-lines" data-testid="draft-empty">
        清单还是空的。可「按演算结果生成清单」「填入示例清单」，或手动「添加换件条目」。
      </p>
    </div>

    <p v-if="error" class="feedback" role="alert" data-testid="composer-error">{{ error }}</p>
    <p v-if="success" class="ho-success" role="status" data-testid="composer-success">{{ success }}</p>

    <div class="actions action-row ho-issue-row">
      <AppButton primary data-testid="issue-order" :disabled="readerLocked || !rows.length" @click="issue(true)">签发并导出指令文件</AppButton>
      <AppButton secondary data-testid="issue-only" :disabled="readerLocked || !rows.length" @click="issue(false)">仅签发本版</AppButton>
      <AppButton v-if="lastPkg" secondary data-testid="export-last-issued" @click="exportLast">重新导出刚签发的 v{{ lastPkg.version }}</AppButton>
    </div>
    <p class="ho-seal-note">每份指令均带 HMAC 离线封签与版本号；导出的 JSON 可通过 U 盘/内网拷贝到执行端电脑，断网可用。</p>
  </section>
</template>
