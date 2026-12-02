<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { provideDraftStore } from './composables/draftStore'
import { useInboxStore } from './composables/inboxStore'
import { useMessageStore } from './composables/messageStore'
import {
  recordingStatus,
  formatRecordingTime,
} from './composables/recordingStatus'
import { authStore } from './stores/auth'
import TenantSwitcher from './components/TenantSwitcher.vue'
import { useVisiblePolling } from './composables/visiblePolling'
import { clearChatDrafts } from './composables/chatDrafts'
import { clearRequestContext } from './api/request-context'
import { fetchMe } from './api/auth'
import { canLeaveSpace } from './composables/spaceLeaveGuard'

const spaceUnavailable = ref(false)
const onSpaceUnavailable = () => { spaceUnavailable.value = true }
const recoverSpace = async () => {
  if (!(await canLeaveSpace())) return
  clearRequestContext()
  try {
    authStore.setUser(await fetchMe())
    spaceUnavailable.value = false
    await router.push('/')
  } catch { ElMessage.error('暂时无法恢复空间，请稍后重试') }
}
const onAccountChanged = (event: StorageEvent) => {
  if (event.key === 'meetmind.token' && event.newValue !== authStore.token) {
    clearChatDrafts()
    window.location.reload()
  }
}
onMounted(() => {
  window.addEventListener('meetmind:space-unavailable', onSpaceUnavailable)
  window.addEventListener('storage', onAccountChanged)
})
onBeforeUnmount(() => {
  window.removeEventListener('meetmind:space-unavailable', onSpaceUnavailable)
  window.removeEventListener('storage', onAccountChanged)
})

const draftStore = provideDraftStore()
const inboxStore = useInboxStore()
const messageStore = useMessageStore()

const route = useRoute()
const router = useRouter()

/**
 * 登录页不渲染侧栏与内容框架。
 *
 * 用 route.meta.requiresAuth === false 判断，
 * 后续再加公开页面时无需改这里。
 */
const isPublicPage = computed(() => route.meta.requiresAuth === false)

const currentUser = computed(() => authStore.user)

/**
 * 当前空间 id，用作 router-view 的 key。
 *
 * 切换空间后 key 变化 → 页面组件整体重建 → 各页 onMounted 重新拉数据。
 * 这比 location.reload() 好：不白屏、不丢滚动位置之外的状态，
 * 也比让每个页面自己 watch 空间变化可靠 —— 新增页面不会漏。
 */
const spaceKey = computed(() => `${authStore.user?.id ?? 'guest'}:${authStore.user?.activeTenantId ?? 'no-space'}`)
watch(() => authStore.user?.id, () => clearChatDrafts())
useVisiblePolling(async () => {
  await Promise.all([inboxStore.refresh(), messageStore.refresh()])
}, 15000, () => authStore.isAuthenticated.value)

/** 当前是否处于「以他人身份浏览」状态 */
const impersonation = computed(() => authStore.state.impersonation)

/** 后台录音时，在其他页面顶部提示，避免忘了还在录 */
const showRecordingTip = computed(
  () => recordingStatus.recording && route.path !== recordingStatus.path
)

const backToRecording = async () => {
  await router.push(recordingStatus.path || '/minutes')
}

/* =========================
   侧栏导航
   ========================= */

/** 企业空间的所有者 / 管理员才看得到「成员管理」入口 */
const canManageMembers = computed(() => {
  const user = authStore.user

  if (user?.tenantType !== 'COMPANY') return false

  return user.tenantRole === 'OWNER' || user.tenantRole === 'ADMIN'
})

const navItems = computed(() => [
  { path: '/', label: '工作台', count: 0 },
  { path: '/minutes', label: '新建会议', count: 0 },
  { path: '/history', label: '会议', count: 0 },
  { path: '/actions', label: '行动项', count: 0 },
  { path: '/inbox', label: '通知', count: inboxStore.unreadCount.value + messageStore.unreadCount.value },
  { path: '/drafts', label: '草稿箱', count: draftStore.count },
  { path: '/dashboard', label: '数据看板', count: 0 },
  ...(canManageMembers.value ? [{ path: '/settings/members', label: '成员管理', count: 0 }] : []),
])

/** 返回自己的账号 */
const backToMyAccount = async () => {
  authStore.endImpersonation()

  ElMessage.success('已返回自己的账号')

  // 回到用户管理，方便继续处理其他账号
  await router.push('/users')
}

/** 用户名首字，作为侧栏与顶栏的头像 */
const initial = computed(() => currentUser.value?.name?.slice(0, 1) ?? '·')

const isProfile = computed(() => route.path === '/profile')

onMounted(async () => {
  // 未登录时（登录页）不拉草稿数量与角标，避免无谓的 401
  if (authStore.isAuthenticated.value) {
    await Promise.all([draftStore.refresh(), inboxStore.refresh(), messageStore.refresh()])
  }
})

/**
 * 切换空间后重拉侧栏数据。
 *
 * router-view 的 key 会让页面组件自己重建，但侧栏的草稿数、
 * 未读角标挂在 App 上，不会跟着重建 —— 不主动刷新就会看到上一个空间的数字。
 */
watch(spaceKey, async () => {
  draftStore.count = 0
  inboxStore.setUnreadCount(0)
  messageStore.setUnreadCount(0)
  if (!authStore.isAuthenticated.value) return

  await Promise.all([
    draftStore.refresh(),
    inboxStore.refresh(),
    messageStore.refresh(),
  ])
})
</script>

<template>
  <!-- 登录页：整页渲染，不带侧栏 -->
  <router-view v-if="isPublicPage" />

  <div v-else class="app">
    <div class="shell">
      <!-- 竖向侧栏：品牌与空间 → 导航 → 用户 -->
      <aside class="side">
        <router-link to="/" class="brand-row" aria-label="MeetMind 首页">
          <img class="brand-logo" src="/meetmind-logo.svg" alt="MeetMind" width="111" height="30" />
          <span class="brand-sub">AI 智能会议纪要</span>
        </router-link>

        <!-- 空间切换器：决定下面所有数据属于哪个空间，层级高于导航 -->
        <TenantSwitcher />

        <div class="side-navigation">
          <nav class="nav" aria-label="主导航">
            <router-link
              v-for="item in navItems"
              :key="item.path"
              :to="item.path"
              class="nav-item"
            >
              <span class="nav-label">{{ item.label }}</span>

              <span v-if="item.count > 0" class="nav-count">
                {{ item.count > 99 ? '99+' : item.count }}
              </span>
            </router-link>
          </nav>

        </div>

        <!-- 用户：侧栏底部，点进个人中心 -->
        <div class="side-foot">
          <router-link
            to="/profile"
            class="who"
            :class="{ 'who-on': isProfile }"
            :title="`${currentUser?.name} · ${currentUser?.roleLabel}`"
          >
            <span class="who-avatar">
  <img v-if="currentUser?.avatar" :src="currentUser.avatar" alt="" class="who-avatar-img" />
  <template v-else>{{ initial }}</template>
</span>

            <span class="who-meta">
              <b>{{ currentUser?.name }}</b>
              <i>{{ currentUser?.roleLabel }}</i>
            </span>
          </router-link>
        </div>
      </aside>

      <main class="main">
        <div v-if="spaceUnavailable" class="strip" role="alert">
          <span>当前空间已不可用，请返回仍可访问的空间。</span>
          <el-button @click="recoverSpace">返回可用空间</el-button>
        </div>
        <!-- 代登身份提示条：始终可见，避免误以为自己就是对方账号 -->
        <div v-if="impersonation" class="strip strip-impersonation">
          <span class="strip-text">
            正在以 <strong>{{ currentUser?.name }}</strong>
            （{{ currentUser?.phone }}）的身份浏览
          </span>

          <el-button size="small" @click="backToMyAccount">
            返回我的账号
          </el-button>
        </div>

        <!-- 后台录音提示：切到其他页面时仍能看到录音在进行 -->
        <div v-if="showRecordingTip" class="strip strip-recording">
          <span class="strip-dot" />

          <span class="strip-text">
            {{ recordingStatus.paused ? '会议录音已暂停' : '会议录音与转写进行中' }}
            <strong class="num">{{ formatRecordingTime(recordingStatus.seconds) }}</strong>
          </span>

          <el-button size="small" type="primary" @click="backToRecording">
            返回会议
          </el-button>
        </div>

        <router-view v-slot="{ Component }">
          <component :is="Component" :key="`${spaceKey}:${route.path}`" />
        </router-view>
      </main>
    </div>
  </div>
</template>

<style scoped>
.app {
  min-height: 100vh;
  background: var(--desk);
}

.shell {
  display: flex;
  align-items: stretch;
  min-height: 100vh;
}

/* ---------- 左侧竖栏 ---------- */

.side {
  width: var(--rail);
  flex-shrink: 0;

  position: sticky;
  top: 0;
  height: 100vh;

  display: flex;
  flex-direction: column;
  overflow: hidden;

  background: var(--paper);
  border-right: 1px solid var(--rule);
}

.brand-row {
  height: 64px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 20px;

  border-bottom: 1px solid var(--rule);
}

.brand-logo {
  display: block;
  height: 36px;
  width: auto;
  flex-shrink: 0;
}

.brand-sub {
  display: none;
  padding-left: 10px;
  border-left: 1px solid var(--rule);

  font-size: 10.5px;
  color: var(--ink-3);
  letter-spacing: 0.02em;
  white-space: nowrap;
}

.side-navigation {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 8px 16px;
}

.nav-item:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }

/* ---------- 主导航 ---------- */
.nav {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.nav-item {
  display: flex;
  align-items: center;
  gap: 8px;

  height: 36px;
  padding: 0 10px;
  border-radius: 4px;

  font-size: 14px;
  line-height: 20px;
  font-weight: 400;
  color: var(--ink);

  transition: background-color 0.16s, color 0.16s;
}

.nav-item:hover {
  color: var(--ink);
  background: var(--paper-2);
}

.nav-item.router-link-active {
  color: var(--brand-deep);
  font-weight: 500;
  background: var(--brand-soft);
}

.nav-label {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.nav-count {
  margin-left: auto;
  flex-shrink: 0;

  font-family: var(--num);
  font-size: 11px;
  line-height: 1.2;
  min-width: 22px;
  text-align: center;
  padding: 3px 6px;
  border-radius: 6px;

  color: var(--brand-strong);
  background: var(--brand-wash);
}

/* ---------- 用户 ---------- */
.side-foot {
  flex-shrink: 0;
  padding: 10px 8px;
  border-top: 1px solid var(--rule);
}

.who {
  display: flex;
  align-items: center;
  gap: 9px;

  padding: 6px 8px;
  border: 1px solid transparent;
}

.who:hover,
.who-on {
  border-color: var(--rule);
  background: var(--paper-2);
}

.who-avatar {
  width: 26px;
  height: 26px;
  flex-shrink: 0;
  overflow: hidden;

  display: flex;
  align-items: center;
  justify-content: center;

  background: var(--ink);
  color: var(--on-ink);
  font-size: 12px;
  letter-spacing: 0;
}

.who-avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.who-meta {
  min-width: 0;
  display: flex;
  flex-direction: column;
  line-height: 1.25;
}

.who-meta b {
  font-size: 12px;
  font-weight: 600;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.who-meta i {
  font-size: 10.5px;
  font-style: normal;
  color: var(--ink-3);
}

/* ---------- 内容区 ---------- */
.main {
  flex: 1;
  min-width: 0;
}

.strip {
  position: sticky;
  top: 0;
  z-index: 50;

  display: flex;
  align-items: center;
  gap: 12px;
  padding: 9px 22px;

  font-size: 12.5px;
  border-bottom: 1px solid var(--rule);
}

.strip-recording {
  background: var(--vermilion-wash);
  color: #7d2a22;
  border-bottom-color: var(--vermilion-line);
}

.strip-impersonation {
  background: var(--ochre-wash);
  color: var(--ochre-deep);
  border-bottom-color: var(--ochre-line);
}

.strip-text {
  flex: 1;
  min-width: 0;
}

.strip-text strong {
  font-weight: 600;
}

.strip-dot {
  width: 7px;
  height: 7px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--vermilion);
  animation: strip-pulse 1.6s ease-in-out infinite;
}

@keyframes strip-pulse {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }

  50% {
    opacity: 0.4;
    transform: scale(0.82);
  }
}

/* ---------- 窄屏：顶部文字导航 ---------- */
@media (max-width: 1080px) {
  .shell {
    flex-direction: column;
  }

  /* 提示条随内容排布，避免被多行导航遮挡。 */
  .strip {
    position: static;
  }


  .side {
    width: 100%;
    height: auto;
    position: sticky;
    top: 0;
    z-index: 60;

    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    overflow: visible;

    border-right: none;
    border-bottom: 1px solid var(--rule);
    padding-right: 0;
  }

  .brand-row {
    height: 56px;
    padding: 0 14px;
    border-bottom: none;
  }

  .brand-logo {
    height: 26px;
  }

  .brand-sub {
    display: none;
  }

  .side :deep(.space) {
    flex: 1;
    min-width: 0;
    max-width: 280px;
    margin-left: auto;
    padding: 6px;
    border-bottom: 0;
  }

  .side-navigation {
    order: 4;
    flex: 1 1 100%;
    min-width: 0;
    padding: 8px 12px;
    border-top: 1px solid var(--rule-soft);
    overflow: visible;
  }

  .nav {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 2px 4px;
  }
  .nav-item {
    justify-content: center;
    height: 40px;
    padding: 0 4px;
    gap: 4px;
    font-size: 14px;
    white-space: nowrap;
  }
  .nav-count { margin-left: 0; min-width: 18px; padding: 2px 4px; font-size: 10px; }

  .side-foot {
    flex-shrink: 0;
    padding: 0 4px;
    border-top: none;
  }

  .who {
    padding: 4px;
    border-color: transparent;
  }

  .who-meta {
    display: none;
  }
}

@media (max-width: 560px) {
  .brand-row {
    padding: 0 10px;
  }

  .brand-logo {
    height: 24px;
  }

  .nav {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
</style>
