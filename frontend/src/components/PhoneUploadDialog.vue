<script setup lang="ts">
import { ref, watch } from 'vue'
import QRCode from 'qrcode'
import { ElMessage } from 'element-plus'
const props = defineProps<{ meetingId: number }>()
const visible = defineModel<boolean>({ default: false })
const qr = ref('')
const localOnly = ['localhost', '127.0.0.1'].includes(window.location.hostname)
const link = () => new URL(`/history/${props.meetingId}/upload?from=phone`, window.location.origin).href
watch(visible, async value => {
  if (!value) return
  qr.value = ''
  try { qr.value = await QRCode.toDataURL(link(), { width: 240, margin: 2 }) }
  catch { ElMessage.error('二维码生成失败，可复制链接') }
})
const copy = async () => {
  try { await navigator.clipboard.writeText(link()); ElMessage.success('上传链接已复制') }
  catch { ElMessage.warning('请手动复制下方链接') }
}
</script>
<template>
  <el-dialog v-model="visible" title="用手机上传到这场会议" width="min(420px, 94vw)">
    <div class="phone-upload">
      <img v-if="qr" :src="qr" width="240" height="240" alt="手机上传会议资料二维码" />
      <p>扫码后登录有权编辑这场会议的账号，选择手机录音或逐字稿。二维码只指向会议页面，不授予额外权限。</p>
      <p v-if="localOnly">本地预览地址无法从手机直接打开；部署到网站后可使用。</p>
      <el-input :model-value="link()" readonly aria-label="手机上传链接" />
      <el-button @click="copy">复制上传链接</el-button>
    </div>
  </el-dialog>
</template>
<style scoped>.phone-upload { display:grid; justify-items:center; gap:12px; }.phone-upload p { margin:0; line-height:1.8; font-size:13px; color:var(--ink-3); }</style>
