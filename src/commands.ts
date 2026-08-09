import { Context } from 'koishi'
import { PicponyService } from './service'

function sendCard(session: any, base64: string) {
  const bot = session?.bot
  const imgMsg = [{ type: 'image', data: { file: `base64://${base64}` } }]
  if (session?.isDirect) {
    return bot?.internal?.sendPrivateMsg(session.userId, imgMsg)
  }
  return bot?.internal?.sendGroupMsg(session.channelId, imgMsg)
}

export function registerCommands(ctx: Context, service: PicponyService) {
  ctx.command('ppstatus', '查看PP站登录状态与用户信息')
    .action(async ({ session }) => {
      if (!service.isLogin) return 'Token 或 Cookie 未配置，请在插件配置中完整填入'

      const result = await service.getUser()
      if (!result.success || !result.user) return `请求失败: ${result.error || '未知错误'}`

      const u = result.user
      const lines = [
        `头像: ${service.assetBase}/${u.avatar}`,
        `用户名: ${u.username}`,
        `UID: ${u.id}`,
        `角色: ${u.role}`,
        `性别: ${u.gender}`,
        `种族: ${u.race}`,
        `简介: ${u.bio || '(空)'}`,
      ]
      return lines.join('\n')
    })

  ctx.command('code', '获取开发者密码')
    .action(async ({ session }) => {
      if (!service.isLogin) return 'Token 或 Cookie 未配置，请先完成配置'

      const result = await service.getDeveloperPassword()
      if (!result.success) return `获取失败: ${result.error || '未知错误'}`

      const base64 = await service.renderPasswordCard(result.password!)
      await sendCard(session, base64)
    })

  ctx.command('notice', '获取网站最新公告')
    .action(async ({ session }) => {
      if (!service.isLogin) return 'Token 或 Cookie 未配置，请先完成配置'

      const result = await service.getAnnouncement()
      if (!result.success || !result.announcement) return `获取失败: ${result.error || '未知错误'}`

      const base64 = await service.renderAnnouncementCard(result.announcement)
      await sendCard(session, base64)
    })

  ctx.command('rank', '查看标签翻译贡献排行榜')
    .action(async ({ session }) => {
      if (!service.isLogin) return 'Token 或 Cookie 未配置，请先完成配置'

      const result = await service.getLeaderboard()
      if (!result.success || !result.entries) return `获取失败: ${result.error || '未知错误'}`

      const base64 = await service.renderRankCard(result.entries, result.total ?? 0, result.translated ?? 0)
      await sendCard(session, base64)
    })

  ctx.command('help', '显示 PicPonyEss 帮助信息')
    .action(async ({ session }) => {
      const cmds = [
        { name: 'code', description: '获取开发者密码' },
        { name: 'notice', description: '获取网站最新公告' },
        { name: 'rank', description: '查看标签翻译贡献排行榜' },
      ]
      const base64 = await service.renderHelpCard(cmds)
      await sendCard(session, base64)
    })
}
