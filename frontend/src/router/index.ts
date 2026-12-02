import { createRouter, createWebHistory } from 'vue-router'

const HomeView = () => import('../views/HomeView.vue')
const MeetMindView = () => import('../views/WorkbenchView.vue')
const MinutesView = () => import('../views/MinutesView.vue')
const UploadMinutesView = () => import('../views/UploadMinutesView.vue')
const InboxView = () => import('../views/InboxView.vue')
const AuditView = () => import('../views/AuditView.vue')
const HistoryView = () => import('../views/HistoryView.vue')
const MeetingDetailView = () => import('../views/MeetingDetailView.vue')
const DraftsView = () => import('../views/DraftsView.vue')
const DashboardView = () => import('../views/DashboardView.vue')
const LoginView = () => import('../views/LoginView.vue')
const ResetPasswordView = () => import('../views/ResetPasswordView.vue')
const ForgotPasswordView = () => import('../views/ForgotPasswordView.vue')
const UsersView = () => import('../views/UsersView.vue')
const MembersView = () => import('../views/MembersView.vue')
const JoinView = () => import('../views/JoinView.vue')
const ProfileView = () => import('../views/ProfileView.vue')
import { authStore, type Permission } from '../stores/auth'

declare module 'vue-router' {
  interface RouteMeta {
    /** 是否需要登录，默认 true */
    requiresAuth?: boolean
    /** 访问该页面所需的权限（满足任意一个即可） */
    permissions?: Permission[]
  }
}

const router = createRouter({
  history: createWebHistory(),

  routes: [
    {
      path: '/login',
      name: 'login',
      component: LoginView,
      meta: { requiresAuth: false },
    },

    {
      /** 自助找回：输入绑定邮箱，收一次性链接 */
      path: '/forgot-password',
      name: 'forgot-password',
      component: ForgotPasswordView,
      meta: { requiresAuth: false },
    },

    {
      /**
       * 重置密码：管理员发来的一次性链接落到这里。
       *
       * 不需要登录——忘记了密码的人本来就没有会话。
       */
      path: '/reset-password',
      name: 'reset-password',
      component: ResetPasswordView,
      meta: { requiresAuth: false },
    },

    {
      /** 工作台：待办验收、纪要核对和近期会议。 */
      path: '/',
      name: 'home',
      component: MeetMindView,
    },

    {
      /** 唯一的新建会议入口 */
      path: '/minutes',
      name: 'minutes',
      component: MinutesView,
    },

    {
      /** 上传录音 / 会议文件，服务端转写后生成纪要 */
      path: '/minutes/upload',
      redirect: '/minutes',
    },

    {
      path: '/minutes/instant',
      redirect: '/minutes',
    },
    {
      path: '/history/:id/record',
      name: 'meeting-record',
      component: HomeView,
    },
    {
      path: '/history/:id/upload',
      name: 'meeting-upload',
      component: UploadMinutesView,
    },
    {
      path: '/history/:id/video',
      name: 'meeting-video',
      component: () => import('../views/VideoMeetingView.vue'),
    },

    {
      path: '/dashboard',
      name: 'dashboard',
      component: DashboardView,
    },

    {
      path: '/drafts',
      name: 'drafts',
      component: DraftsView,
    },

    {
      /** 通知中心：会议通知与私信，待办单独在行动项中处理 */
      path: '/inbox',
      name: 'inbox',
      component: InboxView,
    },
    {
      path: '/actions',
      name: 'actions',
      component: InboxView,
    },

    {
      /** 兼容旧私信入口，统一进入通知中心 */
      path: '/messages',
      name: 'messages',
      redirect: (to) => ({ path: '/inbox', query: { ...to.query, tab: 'messages' } }),
    },

    {
      /** 兼容旧会话直链 */
      path: '/messages/:id',
      name: 'messages-conversation',
      redirect: (to) => ({
        path: '/inbox',
        query: { ...to.query, tab: 'messages', conversation: to.params.id },
      }),
    },

    {
      path: '/history',
      name: 'history',
      component: HistoryView,
    },

    {
      path: '/history/:id',
      name: 'meeting-detail',
      component: MeetingDetailView,
    },

    {
      /**
       * 个人中心。
       *
       * 不放进侧边栏导航：入口是左下角的头像 / 用户名。
       * 任何登录用户都能访问自己的个人中心，因此不设额外权限。
       */
      path: '/profile',
      name: 'profile',
      component: ProfileView,
    },

    {
      /**
       * 审计日志：只读，入口在个人中心（仅具备 audit:read 的角色可见）。
       */
      path: '/audit',
      name: 'audit',
      component: AuditView,
      meta: { permissions: ['audit:read'] },
    },

    {
      /**
       * 用户管理：管理员管所有账号的页面。
       *
       * 同样不占导航栏，入口在个人中心里（仅具备 user:read 的角色可见）。
       */
      path: '/users',
      name: 'users',
      component: UsersView,
      meta: { permissions: ['user:read'] },
    },

    {
      /**
       * 成员管理：管"谁在这个空间里"（角色、移出）。
       *
       * 与 /users 分开：那边管账号（建号、密码、停用），
       * 混在一起用户分不清"删除"到底是删账号还是移出企业。
       *
       * 还需要 user:manage 权限 —— 只有空间 OWNER / ADMIN 有。
       */
      path: '/settings/members',
      name: 'members',
      component: MembersView,
      meta: { permissions: ['user:manage'] },
    },

    {
      /**
       * 接受邀请。
       *
       * **不要求登录**：先让人看到"你被邀请加入某某公司"，
       * 再引导去登录/注册。要求先登录的话，用户根本不知道这个链接是干什么的。
       */
      path: '/join/:token',
      name: 'join',
      component: JoinView,
      meta: { requiresAuth: false },
    },

    {
      // 未匹配到的路径回首页，避免白屏
      path: '/:pathMatch(.*)*',
      redirect: '/',
    },
  ],
})

/**
 * 全局路由守卫。
 *
 * 前端守卫只负责体验（避免闪一下未授权页面），
 * 真正的权限判定始终在后端 —— 前端隐藏按钮不等于安全。
 */
router.beforeEach((to) => {
  if (to.path === '/users' && (authStore.user?.role !== 'SUPER_ADMIN' || authStore.isImpersonating.value)) return { path: '/' }
  if (to.path === '/settings/members' && authStore.user?.tenantType !== 'COMPANY') return { path: '/' }
  const requiresAuth = to.meta.requiresAuth !== false

  if (!requiresAuth) {
    // 已登录还去登录页就直接回首页
    if (to.name === 'login' && authStore.isAuthenticated.value) {
      return { path: '/' }
    }

    return true
  }

  if (!authStore.isAuthenticated.value) {
    return {
      path: '/login',
      query: { redirect: to.fullPath },
    }
  }

  const required = to.meta.permissions

  if (required?.length && !authStore.canAny(required)) {
    // 无权访问时回首页；后端同样会拒绝，这里只是避免看到空页面
    return { path: '/' }
  }

  return true
})

export default router
