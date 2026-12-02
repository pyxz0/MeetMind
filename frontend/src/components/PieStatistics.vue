<script setup lang="ts">
import { computed, ref } from 'vue'

const props = withDefaults(
  defineProps<{
    title: string
    segments: { key: string; label: string; count: number; color: string }[]
    unit?: string
  }>(),
  { unit: '项' },
)

const activeKey = ref<string | null>(null)
const segments = computed(() =>
  props.segments.map((segment) => ({
    ...segment,
    count: Number.isFinite(segment.count) ? Math.max(0, segment.count) : 0,
  })),
)
const total = computed(() =>
  segments.value.reduce((sum, segment) => sum + segment.count, 0),
)
const numberFormat = new Intl.NumberFormat('zh-CN', {
  maximumFractionDigits: 1,
})
const percentage = (count: number) => {
  const value = total.value ? (count / total.value) * 100 : 0
  return value > 0 && value < 0.1 ? '<0.1%' : `${numberFormat.format(value)}%`
}
const summary = computed(
  () =>
    `${props.title}，共 ${total.value} ${props.unit}。${segments.value
      .map(
        (segment) =>
          `${segment.label} ${segment.count} ${props.unit}，占 ${percentage(segment.count)}`,
      )
      .join('；')}`,
)

const point = (angle: number, radius: number) => ({
  x: 120 + Math.cos(angle) * radius,
  y: 120 + Math.sin(angle) * radius,
})

const slices = computed(() => {
  let angle = -Math.PI / 2
  return segments.value
    .filter((segment) => segment.count > 0)
    .map((segment) => {
      const fraction = segment.count / total.value
      const endAngle = angle + fraction * Math.PI * 2
      const start = point(angle, 104)
      const end = point(endAngle, 104)
      const label = point(angle + fraction * Math.PI, 66)
      const path = `M 120 120 L ${start.x} ${start.y} A 104 104 0 ${fraction > 0.5 ? 1 : 0} 1 ${end.x} ${end.y} Z`
      angle = endAngle
      return { ...segment, fraction, path, label }
    })
})
</script>

<template>
  <div class="pie-statistics">
    <figure class="pie-figure">
      <svg
        class="pie-chart"
        viewBox="0 0 240 240"
        role="img"
        :aria-label="summary"
        @mouseleave="activeKey = null"
      >
        <template v-if="total > 0">
          <g
            v-for="slice in slices"
            :key="slice.key"
            class="pie-slice"
            :class="{ 'is-muted': activeKey && activeKey !== slice.key }"
            :fill="slice.color"
            @mouseenter="activeKey = slice.key"
          >
            <title>
              {{ slice.label }}：{{ slice.count }} {{ unit }}（{{
                percentage(slice.count)
              }}）
            </title>
            <circle v-if="slice.fraction === 1" cx="120" cy="120" r="104" />
            <path v-else :d="slice.path" />
            <text
              v-if="slice.fraction >= 0.08"
              :x="slice.fraction === 1 ? 120 : slice.label.x"
              :y="slice.fraction === 1 ? 120 : slice.label.y"
              class="pie-label"
            >
              {{ percentage(slice.count) }}
            </text>
          </g>
        </template>
        <template v-else>
          <circle cx="120" cy="120" r="104" fill="var(--paper-3)" />
          <text x="120" y="120" class="pie-empty">暂无数据</text>
        </template>
      </svg>
      <figcaption>
        合计 <strong class="num">{{ total.toLocaleString('zh-CN') }}</strong>
        {{ unit }}
      </figcaption>
    </figure>

    <table class="pie-table" :aria-label="`${title}数量与占比`">
      <thead>
        <tr>
          <th scope="col">类别</th>
          <th scope="col">数量</th>
          <th scope="col">占比</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="segment in segments"
          :key="segment.key"
          tabindex="0"
          :class="{ 'is-active': activeKey === segment.key }"
          @mouseenter="activeKey = segment.key"
          @mouseleave="activeKey = null"
          @focusin="activeKey = segment.key"
          @focusout="activeKey = null"
        >
          <th scope="row">
            <span class="pie-category"
              ><i :style="{ background: segment.color }" aria-hidden="true" />{{
                segment.label
              }}</span
            >
          </th>
          <td class="num">{{ segment.count.toLocaleString('zh-CN') }}</td>
          <td class="num pie-percent">{{ percentage(segment.count) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.pie-statistics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr));
  align-items: center;
  gap: 18px;
  padding: 22px 0 12px;
}
.pie-figure {
  margin: 0;
  text-align: center;
  min-width: 0;
}
.pie-chart {
  display: block;
  width: 100%;
  max-width: 232px;
  margin: 0 auto;
  overflow: visible;
}
.pie-slice {
  transition: opacity 0.15s;
}
.pie-slice path,
.pie-slice circle {
  stroke: var(--paper);
  stroke-width: 2;
  stroke-linejoin: round;
}
.pie-slice.is-muted {
  opacity: 0.35;
}
.pie-label {
  fill: #fff;
  font-size: 14px;
  font-family: var(--ui);
  font-weight: 600;
  text-anchor: middle;
  dominant-baseline: central;
  pointer-events: none;
  paint-order: stroke;
  stroke: rgb(0 0 0 / 20%);
  stroke-width: 2px;
}
.pie-empty {
  fill: var(--ink-3);
  font-size: 15px;
  text-anchor: middle;
  dominant-baseline: central;
}
figcaption {
  color: var(--ink-3);
  font-size: 13px;
  line-height: 1.6;
}
figcaption strong {
  font-size: 19px;
  color: var(--ink);
  margin: 0 4px;
}
.pie-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}
.pie-table th,
.pie-table td {
  padding: 12px 6px;
  border-bottom: 1px solid var(--rule-soft);
}
.pie-table thead th {
  color: var(--ink-3);
  font-size: 12px;
  font-weight: 400;
}
.pie-table th {
  text-align: left;
  font-weight: 400;
}
.pie-table td,
.pie-table thead th:not(:first-child) {
  text-align: right;
  white-space: nowrap;
}
.pie-table tbody tr:last-child > * {
  border-bottom: 0;
}
.pie-table tbody tr.is-active {
  background: var(--paper-2);
}
.pie-table tbody tr:focus-visible {
  outline: 2px solid var(--brand);
  outline-offset: 2px;
}
.pie-category {
  display: flex;
  align-items: center;
  gap: 8px;
  overflow-wrap: anywhere;
}
.pie-category i {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex-shrink: 0;
}
.pie-percent {
  color: var(--ink-2);
}
@media (prefers-reduced-motion: reduce) {
  .pie-slice {
    transition: none;
  }
}
</style>
