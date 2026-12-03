<script setup lang="ts">
import { computed, ref } from 'vue'
import { useWorkspace, workspace } from '../../store'
import { rowTime } from '../../core/workspace'
import { downloadJsonFile } from '../../core/handoffFiles'
import {
  lineCompletion,
  revertedToEarlierContent,
  seriesProgress,
} from '../../domain/handoff/engine'
import { buildReceiptBundle, safeFileName } from '../../domain/handoff/protocol'
import { shortId, type InstructionLine, type InstructionPackage } from '../../domain/handoff/types'

const props = defineProps<{ pkg: InstructionPackage | undefined }>()

const app = useWorkspace()
const actionError = ref('')
const exportNote = ref('')

const storeData = computed(() => ({ packages: app.state.orders, receipts: app.state.receipts }))
const progress = computed(() => (props.pkg ? seriesProgress(storeData.value, props.pkg) : null))
const seriesReceipts = computed(() =>
  props.pkg ? app.state.receipts.filter((receipt) => receipt.seriesId === props.pkg!.seriesId) : [],
)
const readerLocked = computed(() => app.state.role === 'reader')
const percent = computed(() => {
  if (!progress.value || !progress.value.total) return 0
  return Math.round((progress.value.done / progress.value.total) * 100)
})

function completion(line: InstructionLine) {
  return props.pkg ? lineCompletion(storeData.value, props.pkg, line) : { done: false, carried: false }
}

function reverted(line: InstructionLine): boolean {
  return props.pkg ? revertedToEarlierContent(storeData.value, props.pkg, line) : false
}

function registerOne(line: InstructionLine) {
  if (!props.pkg) return
  actionError.value = ''
  const error = workspace.executeHandoffLines(props.pkg.seriesId, props.pkg.packageId, [line.lineId])
  if (error) actionError.value = error
}

function registerAll() {
  if (!props.pkg || !progress.value) return
  actionError.value = ''
  const ids = progress.value.pendingLines.map((item) => item.line.lineId)
  const error = workspace.executeHandoffLines(props.pkg.seriesId, props.pkg.packageId, ids)
  if (error) actionError.value = error
}

function exportReceipts() {
  if (!props.pkg) return
  exportNote.value = ''
  if (!seriesReceipts.value.length) {
    actionError.value = '本系列还没有已登记的回执，请先逐条登记执行。'
    return
  }
  const bundle = buildReceiptBundle(seriesReceipts.value)
  downloadJsonFile(`执行回执-${safeFileName(props.pkg.seriesId)}.json`, bundle)
  exportNote.value = `已导出包含 ${bundle.envelopes.length} 条回执的文件，可交回签发端导入。`
}
</script>

<template>
  <section class="panel ho-executor" data-testid="executor-panel">
    <div class="ho-panel-head">
      <div>
        <h2>执行端 · 换件执行与回执</h2>
        <p class="ho-sub">导入指令后新版即刻可执行；每条按「系列 + 条目 + 修订号」核对回执。</p>
      </div>
      <StatusPill v-if="progress" :tone="progress.done === progress.total ? 'good' : 'warn'" data-testid="exec-progress-pill">
        {{ progress.done === progress.total ? '本版已全部回执' : `待执行 ${progress.total - progress.done}/${progress.total}` }}
      </StatusPill>
    </div>

    <div v-if="!pkg" class="ho-exec-empty" data-testid="executor-empty">
      <p><strong>尚未接收换件指令。</strong></p>
      <p>请在页面顶部「交接文件收发」中选择签发端导出的 <code>换件指令-…-vN.json</code> 文件；乱序到达的新旧版本都会按版本号自动归位。</p>
    </div>

    <template v-else>
      <article class="ho-active-order" data-testid="active-order" :data-series-id="pkg.seriesId" :data-version="pkg.version">
        <header class="ho-active-head">
          <div>
            <h3>{{ pkg.seriesTitle }} <span class="ho-version-tag">v{{ pkg.version }}</span></h3>
            <p class="ho-meta-line">
              指令包 {{ shortId(pkg.packageId, 12) }} · 签发于 {{ rowTime(pkg.issuedAt) }} · {{ pkg.signer.name }}
              <span class="ho-seal-ok">封签有效</span>
            </p>
            <p v-if="pkg.note" class="ho-order-note">{{ pkg.note }}</p>
          </div>
        </header>
        <div class="ho-progress-track" aria-hidden="true"><span class="ho-progress-fill" :style="{ width: percent + '%' }"></span></div>
        <p class="ho-progress-text" data-testid="exec-progress-text">本版 {{ progress?.done }} / {{ progress?.total }} 条已有有效回执（含改版沿用）。</p>
      </article>

      <div class="ho-exec-lines">
        <article
          v-for="line in pkg.lines"
          :key="line.lineId + '@' + line.rev"
          class="ho-exec-line"
          data-testid="exec-line"
          :data-line-id="line.lineId"
          :data-rev="line.rev"
        >
          <header class="ho-exec-line-head">
            <span class="ho-line-no">{{ String(line.order).padStart(2, '0') }}</span>
            <div class="ho-exec-title">
              <h3>{{ line.originalName }}</h3>
              <p class="ho-meta-line">{{ line.caseName }} · 编号 {{ line.originalId || '—' }} · {{ line.window }} · {{ line.action }}</p>
            </div>
            <StatusPill :tone="completion(line).done ? 'good' : (reverted(line) ? 'warn' : 'warn')" data-testid="line-status">
              <template v-if="completion(line).done">
                {{ completion(line).carried ? '沿用原回执' : '已登记回执' }}
              </template>
              <template v-else>{{ reverted(line) ? '需重新确认' : '待执行' }}</template>
            </StatusPill>
          </header>
          <p class="ho-line-detail">{{ line.detail }}</p>
          <p class="ho-copy-line">复制件：{{ line.copyName || '未指定' }} · 条目修订 <code>r{{ line.rev }}</code></p>

          <div class="ho-line-footer">
            <div v-if="completion(line).done" class="ho-receipt-info" data-testid="receipt-info">
              <span class="ho-receipt-id">回执 {{ shortId(completion(line).receipt!.receiptId, 10) }}</span>
              <small>{{ rowTime(completion(line).receipt!.executedAt) }} · {{ completion(line).receipt!.executor.name }}</small>
              <small v-if="completion(line).carried" class="ho-carried-note">该条目在改版中未变动，原回执对当前 r{{ line.rev }} 继续有效，无需重复执行。</small>
              <small v-else-if="reverted(line)" class="ho-reconfirm-note">该条目曾改作他样又改回相同内容，本版按新修订 r{{ line.rev }} 重新确认。</small>
            </div>
            <div v-else class="ho-pending-info">
              <p v-if="reverted(line)" class="ho-reconfirm-note" data-testid="revert-warning">
                内容虽与某个旧版完全相同，但条目经过改版、修订号已是 r{{ line.rev }}，旧回执不能顶替，本条必须重新确认后再登记执行。
              </p>
              <AppButton primary data-testid="register-receipt" :data-line-id="line.lineId" :disabled="readerLocked" @click="registerOne(line)">
                登记执行回执
              </AppButton>
            </div>
          </div>
        </article>
      </div>

      <p v-if="actionError" class="feedback" role="alert" data-testid="executor-error">{{ actionError }}</p>
      <p v-if="exportNote" class="ho-success" role="status" data-testid="receipt-export-note">{{ exportNote }}</p>

      <div class="actions action-row ho-exec-actions">
        <AppButton primary data-testid="register-all" :disabled="readerLocked || progress?.done === progress?.total" @click="registerAll">
          全部登记待执行条目{{ progress && progress.pendingLines.length ? `（${progress.pendingLines.length}）` : '' }}
        </AppButton>
        <AppButton secondary data-testid="export-receipts" :disabled="readerLocked || !seriesReceipts.length" @click="exportReceipts">
          导出执行回执文件（{{ seriesReceipts.length }} 条）
        </AppButton>
      </div>
      <p class="ho-seal-note">导出的回执为带封签 JSON 批次文件；同一文件中断后重复导入时，已收回执按回执号自动跳过，不会重复登记。</p>
    </template>
  </section>
</template>
