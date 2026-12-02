<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { videoStatus, type VideoStatus } from '../api/video'
const props = defineProps<{ meetingId: number }>()
const router = useRouter()
const status = ref<VideoStatus>()
onMounted(async () => { try { status.value = await videoStatus(props.meetingId) } catch { /* No room entry without an authorized status. */ } })
</script>
<template>
  <section v-if="status?.eligible" class="video-entry">
    <div><strong>站内视频会议</strong><p>{{ status.message }}</p></div>
    <el-button :disabled="!status.ready" @click="router.push(`/history/${meetingId}/video`)">加入视频会议</el-button>
  </section>
</template>
<style scoped>
.video-entry { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:12px; padding:18px 0; border-bottom:1px solid var(--rule); }
.video-entry p { margin:6px 0 0; font-size:13px; color:var(--ink-3); line-height:1.7; }
</style>
