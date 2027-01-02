import { Context, h } from 'koishi'
import { ApiError } from './api'
import type { PicponyService } from './service'
import type { Announcement } from './types'
import { formatDateYmd } from './utils'

const DEFAULT_CODE_AUTHORITY = 3

function card(base64: string) {
  return h.image(`data:image/png;base64,${base64}`)
}

export async function passwordMessage(service: PicponyService) {
  if (!service.puppeteer) throw new ApiError('需启用 Puppeteer 后才能发送维护码卡片')
  const password = await service.getDeveloperPassword()
  return card(await service.renderPasswordCard(password))
}

export async function announcementMessage(service: PicponyService, ann: Announcement) {
  if (service.puppeteer) return card(await service.renderAnnouncementCard(ann))
  return h.text(`${ann.title} · ${ann.version}（${formatDateYmd(ann.created_at)}）\n${ann.content}`)
}

function reply(make: () => Promise<h>) {
  return async () => {
    try {
      return await make()
    } catch (err) {
      return h.text(err instanceof ApiError ? `请求失败：${err.message}` : '生成卡片失败，请检查 Puppeteer 服务')
    }
  }
}

export function registerCommands(ctx: Context, service: PicponyService) {
  ctx.command('ppstatus', '查看 PicPony 登录状态与用户信息')
    .action(reply(async () => {
      const u = await service.getUser()
      return h.text([
        `头像: ${service.avatarUrl(u.avatar) || '(未设置)'}`,
        `用户名: ${u.username}`,
        `UID: ${u.id}`,
        `角色: ${u.role}`,
        `性别: ${u.gender || '(未设置)'}`,
        `种族: ${u.race || '(未设置)'}`,
        `简介: ${u.bio || '(空)'}`,
      ].join('\n'))
    }))

  const showPassword = reply(() => passwordMessage(service))
  // 新命令由 Koishi 按当前权限配置鉴权；同名命令会复用其他插件的权限，不能直接信任。
  const sharedCode = !!ctx.$commander.get('code')
  ctx.command('code', '获取开发者维护码', sharedCode ? {} : { authority: DEFAULT_CODE_AUTHORITY })
    .userFields(['authority'])
    .action(({ session }) => {
      if (!session?.user) return '无法确认 Koishi 用户权限，未请求维护码。'
      if (sharedCode && !(session.user.authority >= DEFAULT_CODE_AUTHORITY)) {
        return session.text('internal.low-authority')
      }
      return showPassword()
    })

  ctx.command('notice', '获取网站最新公告')
    .action(reply(async () => {
      const ann = await service.getAnnouncement()
      return ann ? announcementMessage(service, ann) : h.text('暂无公告')
    }))

  ctx.command('rank', '查看标签翻译贡献排行榜')
    .action(reply(async () => {
      const stats = await service.getLeaderboard()
      if (service.puppeteer) return card(await service.renderRankCard(stats))
      return h.text([
        '标签翻译贡献排行',
        ...stats.leaderboard.map((entry, i) => `${i + 1}. ${entry.username} · ${entry.count}`),
        `词库翻译进度：${stats.translated} / ${stats.total}`,
      ].join('\n'))
    }))

  ctx.command('help', '显示 PicPony ESS 帮助信息')
    .action(reply(async () => {
      const cmds = [
        { name: 'ppstatus', description: '查看登录状态与用户信息' },
        { name: 'code', description: '获取开发者维护码' },
        { name: 'notice', description: '获取网站最新公告' },
        { name: 'rank', description: '查看标签翻译贡献排行榜' },
      ]
      if (service.puppeteer) return card(await service.renderHelpCard(cmds))
      return h.text(cmds.map(cmd => `${cmd.name} · ${cmd.description}`).join('\n'))
    }))
}
