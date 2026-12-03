<script setup lang="ts">
import { computed } from 'vue'
import { useWorkspace } from '../../store'
import { rowTime } from '../../core/workspace'
import { downloadJsonFile } from '../../core/handoffFiles'
import { classifyReceipt, lineCompletion, packagesOfSeries } from '../../domain/handoff/engine'
import { shortId, type InstructionPackage } from '../../domain/handoff/types'

const props = defineProps<{ seriesId: string }>()

const app = useWorkspace()

const storeData = computed(() => ({ packages: app.state.orders, receipts: app.state.receipts }))
const packages = computed<InstructionPackage[]>(() => packagesOfSeries(storeData.value, props.seriesId))
const current = computed(() => packages.value[packages.value.length - 1])
const versionCards = computed(() => [...packages.value].reverse())

const seriesReceipts = computed(() =>
  app.state.receipts
    .filter((receipt) => receipt.seriesId === props.seriesId)
    .sort((a, b) => b.executedAt.localeCompare(a.executedAt)),
)

const ledger = computed(() =>
  seriesReceipts.value.map((receipt) => ({ receipt, match: classifyReceipt(storeData.value, receipt) })),
)

const staleNotes = computed(() =>
  ledger.value
    .filter((item) => item.match.scope === 'history' && item.match.staleAgainstCurrent)
    .map((item) => item.receipt),
)

function completion(pkg: InstructionPackage, lineId: string, rev: number) {
  const line = pkg.lines.find((item) => item.lineId === lineId && item.rev === rev)
  return line ? lineCompletion(storeData.value, pkg, line) : { done: false, carried: false }
}

function exportVersion(pkg: InstructionPackage) {
  downloadJsonFile(`换件指令-${pkg.seriesId}-v${pkg.version}.json`, pkg)
}

function toneForScope(scope: string): 'good' | 'warn' | 'neutral' {
  if (scope === 'current') return 'good'
  if (scope === 'history') return 'warn'
  return 'neutral'
}
</script>

<template>
  <section class="panel ho-history" data-testid="history-panel">
    <div class="ho-panel-head">
      <div>
        <h2>签发端 · 版本档案与执行记录</h2>
        <p class="ho-sub">旧指令版本与每条回执永久留档；迟到的旧回执只核对旧修订，不能把已变更的现行条目标成完成。</p>
      </div>
      <StatusPill v-if="current" tone="good" data-testid="history-current-version">现行 v{{ current.version }}</StatusPill>
    </div>

    <div v-if="staleNotes.length" class="ho-stale-box" data-testid="stale-receipts">
      <h3>迟到旧回执核对</h3>
      <p v-for="receipt in staleNotes" :key="receipt.receiptId" class="ho-stale-note" data-testid="stale-receipt-note">
        <strong>回执 {{ shortId(receipt.receiptId, 10) }}</strong>：{{ classifyReceipt(storeData, receipt).label }}。
        该回执到达后只登记到旧版本记录，现行版本对应条目仍为待确认状态。
      </p>
    </div>

    <div class="ho-version-list">
      <article
        v-for="pkg in versionCards"
        :key="pkg.packageId"
        class="ho-version-card"
        :class="{ current: current?.packageId === pkg.packageId }"
        data-testid="version-item"
        :data-version="pkg.version"
      >
        <header class="ho-version-head">
          <div>
            <h3>第 {{ pkg.version }} 版 <span v-if="current?.packageId === pkg.packageId" class="ho-current-tag">现行版本</span><span v-else class="ho-archived-tag">已归档旧版</span></h3>
            <p class="ho-meta-line">{{ rowTime(pkg.issuedAt) }} · {{ pkg.signer.name }} · 封签有效 · 包号 {{ shortId(pkg.packageId, 12) }}</p>
            <p v-if="pkg.note" class="ho-order-note">{{ pkg.note }}</p>
          </div>
          <AppButton class="small-button" data-testid="export-version" :data-version="pkg.version" @click="exportVersion(pkg)">导出此版指令</AppButton>
        </header>
        <ul class="ho-version-lines">
          <li v-for="line in pkg.lines" :key="line.lineId + '@' + line.rev" data-testid="version-line" :data-line-id="line.lineId" :data-rev="line.rev">
            <span class="ho-version-line-name">{{ line.originalName }} <code>r{{ line.rev }}</code></span>
            <span class="ho-version-line-window">{{ line.caseName }} · {{ line.window }}</span>
            <StatusPill :tone="completion(pkg, line.lineId, line.rev).done ? 'good' : 'neutral'" data-testid="version-line-status">
              <template v-if="completion(pkg, line.lineId, line.rev).done">
                已完成<template v-if="completion(pkg, line.lineId, line.rev).carried">（原回执沿用）</template>
                · {{ shortId(completion(pkg, line.lineId, line.rev).receipt!.receiptId, 8) }}
              </template>
              <template v-else>未回执</template>
            </StatusPill>
          </li>
        </ul>
      </article>
    </div>

    <div class="ho-ledger">
      <h3>执行回执台账（{{ ledger.length }}）</h3>
      <div class="table-scroll">
        <table data-testid="receipt-ledger">
          <thead>
            <tr><th>回执号</th><th>换件条目</th><th>修订</th><th>执行人</th><th>执行时间</th><th>核对结果</th></tr>
          </thead>
          <tbody>
            <tr v-for="item in ledger" :key="item.receipt.receiptId" data-testid="receipt-row">
              <td><code>{{ shortId(item.receipt.receiptId, 12) }}</code></td>
              <td>{{ item.match.line?.originalName ?? item.receipt.lineId }}</td>
              <td><code>r{{ item.receipt.lineRev }}</code></td>
              <td>{{ item.receipt.executor.name }}</td>
              <td>{{ rowTime(item.receipt.executedAt) }}</td>
              <td><StatusPill :tone="toneForScope(item.match.scope)">{{ item.match.label }}</StatusPill></td>
            </tr>
            <tr v-if="!ledger.length">
              <td colspan="6" class="ho-ledger-empty">暂无回执。执行端登记并导出回执文件后，在页面顶部导入即可在此核对。</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </section>
</template>
