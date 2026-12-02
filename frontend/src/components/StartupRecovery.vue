<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
defineProps<{ retry: () => void; signIn: () => void }>()
const emit = defineEmits<{ online: [] }>()
const reconnect = () => emit('online')
onMounted(() => window.addEventListener('online', reconnect))
onBeforeUnmount(() => window.removeEventListener('online', reconnect))
</script>

<template>
  <main class="startup-recovery" role="alert">
    <img src="/meetmind-logo.svg" alt="MeetMind" width="148" />
    <h1>暂时无法连接会议服务</h1>
    <p>登录信息已保留。请检查网络后重试，连接恢复后将继续打开原页面。</p>
    <p>本机已暂存的录音不会因此删除，恢复连接后可回到对应会议处理。</p>
    <div><button type="button" @click="retry">重新连接</button><button type="button" class="secondary" @click="signIn">更换账号</button></div>
  </main>
</template>

<style scoped>
.startup-recovery { max-width:560px; margin:12vh auto; padding:28px; color:var(--ink); }
h1 { margin:32px 0 16px; font-size:24px; } p { line-height:1.8; color:var(--ink-3); }
button { margin:16px 12px 0 0; border:1px solid var(--brand); border-radius:6px; background:var(--brand); color:white; padding:11px 20px; font:inherit; cursor:pointer; }
.secondary { background:transparent; color:var(--ink); border-color:var(--rule); }
</style>
