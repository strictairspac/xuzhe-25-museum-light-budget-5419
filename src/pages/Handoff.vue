<script setup lang="ts">
import { computed, ref } from 'vue'
import SectionHead from '../components/SectionHead.vue'
import ComposerPanel, { type ComposerMode } from '../components/handoff/ComposerPanel.vue'
import ExecutorPanel from '../components/handoff/ExecutorPanel.vue'
import HistoryPanel from '../components/handoff/HistoryPanel.vue'
import LegacyHandoffPanel from '../components/handoff/LegacyHandoffPanel.vue'
import { useWorkspace, workspace } from '../store'
import { meta } from '../core/workspace'
import { readFileAsText } from '../core/handoffFiles'
import { currentPackageOfSeries, seriesSummaries, type HandoffImportReport } from '../domain/handoff/engine'
import type { InstructionPackage } from '../domain/handoff/types'

const NEW_SERIES = '__new__'
const app = useWorkspace()

const selectedSeries = ref<string>(NEW_SERIES)
const report = ref<HandoffImportReport | null>(null)
const reading = ref(false)

const summaries = computed(() => seriesSummaries({ packages: app.state.orders, receipts: app.state.receipts }))

const composerMode = computed<ComposerMode>(() =>
  selectedSeries.value === NEW_SERIES
    ? { kind: 'new' }
    : { kind: 'series', seriesId: selectedSeries.value },
)

const currentPkg = computed<InstructionPackage | undefined>(() =>
  selectedSeries.value === NEW_SERIES
    ? undefined
    : currentPackageOfSeries({ packages: app.state.orders, receipts: app.state.receipts }, selectedSeries.value),
)

function selectSeries(seriesId: string) {
  selectedSeries.value = seriesId
}

function onIssued(pkg: InstructionPackage) {
  selectedSeries.value = pkg.seriesId
}

async function handleFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  reading.value = true
  try {
    const text = await readFileAsText(file)
    report.value = workspace.importHandoffText(file.name, text)
    // 导入的指令若属于尚未打开的系列，自动切到该系列，让执行面板立即呈现新版。
    const firstPkg = report.value.packages.find((item) => item.status !== 'duplicate')?.package
    if (firstPkg) selectedSeries.value = firstPkg.seriesId
    const firstReceipt = report.value.receipts[0]?.receipt
    if (firstReceipt && selectedSeries.value === NEW_SERIES) selectedSeries.value = firstReceipt.seriesId
  } catch (error) {
    report.value = {
      fileName: file.name,
      packages: [],
      receipts: [],
      errors: [],
      fatal: error instanceof Error ? error.message : '交接文件读取失败。',
      totals: { packageAdded: 0, packageDuplicate: 0, oldArchived: 0, receiptAdded: 0, receiptDuplicate: 0 },
    }
  } finally {
    reading.value = false
  }
}

function outcomeTone(status: string): 'good' | 'warn' | 'neutral' {
  if (status === 'current' || status === 'added') return 'good'
  if (status === 'archived-old') return 'warn'
  return 'neutral'
}
</script>

<template>
  <main data-testid="handoff-page">
    <SectionHead
      :title="meta.modules[3]"
      hint="两台电脑离线交接：收发已签换件指令与执行回执。版本乱序时新版先行、旧版归档；回执按条目修订精确核对，重试不重复入账。"
    />

    <ol class="ho-flow" data-testid="handoff-flow">
      <li><span class="ho-flow-no">1</span><div><strong>签发端</strong><p>按演算结论或示例整理换件条目，签发并导出带封签的指令 JSON。</p></div></li>
      <li><span class="ho-flow-no">2</span><div><strong>执行端</strong><p>导入指令文件，新版到手即可逐条登记执行，导出执行回执批次文件。</p></div></li>
      <li><span class="ho-flow-no">3</span><div><strong>签发端</strong><p>导入回执，核对现行版本完成情况，并可查询每个旧指令版本的执行记录。</p></div></li>
    </ol>

    <section class="panel ho-import" data-testid="import-panel">
      <div class="ho-panel-head">
        <div>
          <h2>交接文件收发</h2>
          <p class="ho-sub">选择另一台电脑导出的 JSON 文件；指令与回执可分别导入，也支持含多份信封的批次文件。</p>
        </div>
        <StatusPill :tone="app.state.role === 'reader' ? 'neutral' : 'good'">
          {{ app.state.role === 'reader' ? '访客只读' : '可导入交接文件' }}
        </StatusPill>
      </div>
      <div class="ho-file-row">
        <label class="file-drop" data-testid="order-import-drop">
          <input
            type="file"
            data-testid="order-file-input"
            aria-label="导入换件指令文件"
            accept="application/json,.json"
            :disabled="app.state.role === 'reader' || reading"
            @change="handleFileChange"
          />
          <span class="file-drop-body">
            <strong>导入换件指令文件</strong>
            <small>接收「换件指令-系列-vN.json」；新版立即生效，迟到旧版自动归档不顶替</small>
          </span>
        </label>
        <label class="file-drop" data-testid="receipt-import-drop">
          <input
            type="file"
            data-testid="receipt-file-input"
            aria-label="导入执行回执文件"
            accept="application/json,.json"
            :disabled="app.state.role === 'reader' || reading"
            @change="handleFileChange"
          />
          <span class="file-drop-body">
            <strong>导入执行回执文件</strong>
            <small>接收「执行回执-系列.json」批次；按回执号去重，中断重试不重复登记</small>
          </span>
        </label>
      </div>

      <div v-if="report" class="ho-report" data-testid="import-report" aria-live="polite">
        <p v-if="report.fatal" class="feedback" role="alert" data-testid="import-fatal">{{ report.fatal }}</p>
        <template v-else>
          <p class="ho-report-summary" data-testid="import-summary">
            <strong>{{ report.fileName }}</strong>：
            接收新版指令 {{ report.totals.packageAdded }} 份 · 归档迟到旧版 {{ report.totals.oldArchived }} 份 ·
            重复指令跳过 {{ report.totals.packageDuplicate }} 份；
            登记回执 {{ report.totals.receiptAdded }} 条 · 重复回执跳过 {{ report.totals.receiptDuplicate }} 条。
          </p>
          <ul class="ho-report-list">
            <li v-for="(item, index) in report.packages" :key="'p' + index" :data-testid="`report-package-${item.status}`">
              <StatusPill :tone="outcomeTone(item.status)">{{ item.status === 'current' ? '新版生效' : item.status === 'archived-old' ? '旧版归档' : '重复跳过' }}</StatusPill>
              <span>{{ item.message }}</span>
            </li>
            <li v-for="(item, index) in report.receipts" :key="'r' + index" :data-testid="`report-receipt-${item.status}`">
              <StatusPill :tone="outcomeTone(item.status)">{{ item.status === 'added' ? '回执已登记' : '重复回执' }}</StatusPill>
              <span>{{ item.message }}<em v-if="item.match.label">（{{ item.match.label }}）</em></span>
            </li>
            <li v-for="(error, index) in report.errors" :key="'e' + index" class="ho-report-error" role="alert">
              <StatusPill tone="warn">未接收</StatusPill><span>{{ error }}</span>
            </li>
          </ul>
        </template>
      </div>
    </section>

    <nav class="ho-series-tabs" data-testid="series-tabs" aria-label="指令系列">
      <button
        type="button"
        class="ho-series-tab"
        :class="{ active: selectedSeries === NEW_SERIES }"
        :aria-pressed="selectedSeries === NEW_SERIES"
        data-testid="series-tab-new"
        @click="selectSeries(NEW_SERIES)"
      >
        <strong>＋ 新建指令系列</strong>
        <small>从演算或示例发起首次签发</small>
      </button>
      <button
        v-for="summary in summaries"
        :key="summary.seriesId"
        type="button"
        class="ho-series-tab"
        :class="{ active: selectedSeries === summary.seriesId }"
        :aria-pressed="selectedSeries === summary.seriesId"
        data-testid="series-tab"
        :data-series-id="summary.seriesId"
        @click="selectSeries(summary.seriesId)"
      >
        <strong>{{ summary.seriesTitle }}</strong>
        <small>{{ summary.seriesId }} · 现行 v{{ summary.currentVersion }} · {{ summary.packageCount }} 个版本{{ summary.hasReceipts ? ' · 已有回执' : '' }}</small>
      </button>
    </nav>

    <div class="handoff-grid">
      <div class="handoff-col">
        <ComposerPanel :mode="composerMode" @issued="onIssued" />
      </div>
      <div class="handoff-col">
        <ExecutorPanel :pkg="currentPkg" />
        <section class="panel ho-rules" data-testid="handoff-rules">
          <h2>版本与回执核对规则</h2>
          <ul>
            <li><strong>乱序不顶替：</strong>指令以系列版本号定新旧，新版到手即可执行；迟到的旧版只进版本档案，不覆盖现行版。</li>
            <li><strong>改版沿用：</strong>改版时内容没动的条目保留同一修订号，原回执继续有效。</li>
            <li><strong>改回也要重新确认：</strong>条目改过之后又改回原样，修订号继续递增；即使文字与旧版相同，旧回执也不适用，必须按当前修订重新确认。</li>
            <li><strong>重试不重复：</strong>每条回执有唯一回执号，导入中断后重试，已收下的回执自动跳过。</li>
            <li><strong>旧账可查、旧回执不越位：</strong>签发端保留每个旧指令版本的执行记录；旧回执只对它对应的条目修订生效，不能把已变更的现行指令标成已完成。</li>
          </ul>
        </section>
      </div>
    </div>

    <HistoryPanel v-if="selectedSeries !== NEW_SERIES" :series-id="selectedSeries" />

    <LegacyHandoffPanel />
  </main>
</template>
