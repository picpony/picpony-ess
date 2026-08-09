import { Context, Schema, Logger } from 'koishi'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs'
import { resolve, dirname } from 'path'
import type { Config as Cfg } from './types'
import { PicponyService } from './service'
import { parseBadges } from './utils'

const logger = new Logger('picpony-ess')

export const name = 'picpony-ess'

export { UserInfo } from './types'
export { PicponyService } from './service'

export const Config: Schema<Cfg> = Schema.intersect([
  Schema.object({
    baseUrl: Schema.string()
      .default('https://picpony.top/api.php')
      .description('PicPony API 地址'),
    token: Schema.string()
      .role('secret')
      .description('Token（浏览器 DevTools → Application → Local Storage → site_user_token）'),
    cookie: Schema.string()
      .role('secret')
      .description('完整 Cookie（浏览器 DevTools → Network → 任选一个 picpony.top 请求 → Request Headers → 复制整个 Cookie 的值）'),
  }),
  Schema.object({
    scheduleEnabled: Schema.boolean().default(false).description('启用每日定时推送 developer 密码'),
    scheduleHour: Schema.number().min(0).max(23).default(8).description('推送时间 - 小时 (0-23)'),
    scheduleMinute: Schema.number().min(0).max(59).default(0).description('推送时间 - 分钟 (0-59)'),
    scheduleTargetGroup: Schema.string().description('推送目标群号'),
  }),
  Schema.object({
    announceEnabled: Schema.boolean().default(false).description('启用公告版本检测推送'),
    announceInterval: Schema.number().min(1).max(1440).default(10).description('公告检测间隔 (分钟)'),
    announceTargetGroup: Schema.string().description('公告推送目标群号'),
  }),
])

export function apply(ctx: Context, config: Cfg) {
  const service = new PicponyService(ctx, config)
  ctx.picpony = service

  // DI 容器异步就绪后注入 puppeteer，避免 Proxy 拦截 + 时序问题
  ctx.inject(['puppeteer'], (ctx) => {
    service.puppeteer = ctx.puppeteer
  })

  ctx.command('ppstatus', '查看PP站登录状态与用户信息')
    .action(async ({ session }) => {
      if (!service.isLogin) return 'Token 或 Cookie 未配置，请在插件配置中完整填入'

      const result = await service.getUser()
      if (!result.success || !result.user) return `请求失败: ${result.error || '未知错误'}`

      const u = result.user
      const badges = parseBadges(u.equipped_badges)
      const badgeText = badges.length ? badges.map(b => `🏅${b.name}`).join(' ') : '无'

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

  const codeCmd = ctx.command('code', '获取开发者密码')
    .action(async ({ session }) => {
      if (!service.isLogin) return 'Token 或 Cookie 未配置，请先完成配置'

      const result = await service.getDeveloperPassword()
      if (!result.success) return `获取失败: ${result.error || '未知错误'}`

      const base64 = await service.renderPasswordCard(result.password!)
      const bot = session?.bot as any
      const imgMsg = [{ type: 'image', data: { file: `base64://${base64}` } }]
      if (session?.isDirect) {
        await bot?.internal?.sendPrivateMsg(session.userId, imgMsg)
      } else {
        await bot?.internal?.sendGroupMsg(session.channelId, imgMsg)
      }
    })

  const noticeCmd = ctx.command('notice', '获取最新公告')
    .action(async ({ session }) => {
      if (!service.isLogin) return 'Token 或 Cookie 未配置，请先完成配置'

      const result = await service.getAnnouncement()
      if (!result.success || !result.announcement) return `获取失败: ${result.error || '未知错误'}`

      const base64 = await service.renderAnnouncementCard(result.announcement)
      const bot = session?.bot as any
      const imgMsg = [{ type: 'image', data: { file: `base64://${base64}` } }]
      if (session?.isDirect) {
        await bot?.internal?.sendPrivateMsg(session.userId, imgMsg)
      } else {
        await bot?.internal?.sendGroupMsg(session.channelId, imgMsg)
      }
    })

  const rankCmd = ctx.command('rank', '查看标签翻译贡献排行榜')
    .action(async ({ session }) => {
      if (!service.isLogin) return 'Token 或 Cookie 未配置，请先完成配置'

      const result = await service.getLeaderboard()
      if (!result.success || !result.entries) return `获取失败: ${result.error || '未知错误'}`

      const base64 = await service.renderRankCard(result.entries, result.total ?? 0, result.translated ?? 0)
      const bot = session?.bot as any
      const imgMsg = [{ type: 'image', data: { file: `base64://${base64}` } }]
      if (session?.isDirect) {
        await bot?.internal?.sendPrivateMsg(session.userId, imgMsg)
      } else {
        await bot?.internal?.sendGroupMsg(session.channelId, imgMsg)
      }
    })

  ctx.command('help', '显示 PicPonyEss 帮助信息')
    .action(async ({ session }) => {
      const cmds = [
        { name: 'code', description: '获取开发者密码' },
        { name: 'notice', description: '获取最新公告' },
        { name: 'rank', description: '查看标签翻译贡献排行榜' },
      ]
      const base64 = await service.renderHelpCard(cmds)
      const bot = session?.bot as any
      const imgMsg = [{ type: 'image', data: { file: `base64://${base64}` } }]
      if (session?.isDirect) {
        await bot?.internal?.sendPrivateMsg(session.userId, imgMsg)
      } else {
        await bot?.internal?.sendGroupMsg(session.channelId, imgMsg)
      }
    })

  logger.info('PicPony ESS 已加载')

  if (config.scheduleEnabled && config.scheduleTargetGroup) {
    scheduleDaily(ctx, service, config)
  }

  if (config.announceEnabled && config.announceTargetGroup) {
    startAnnouncePolling(ctx, service, config)
  }
}

function scheduleDaily(ctx: Context, service: PicponyService, config: Cfg) {
  const msPerDay = 24 * 60 * 60 * 1000

  function nextTrigger(): number {
    const now = new Date()
    const target = new Date(now)
    target.setHours(config.scheduleHour, config.scheduleMinute, 0, 0)
    if (target <= now) target.setTime(target.getTime() + msPerDay)
    return target.getTime() - now.getTime()
  }

  const run = async () => {
    try {
      const result = await service.getDeveloperPassword()
      if (!result.success) {
        logger.warn('定时推送失败:', result.error)
        return
      }
      const base64 = await service.renderPasswordCard(result.password!)
      const imgMsg = [{ type: 'image', data: { file: `base64://${base64}` } }]
      const bot = ctx.bots[0] as any
      if (bot) {
        await bot.internal.sendGroupMsg(config.scheduleTargetGroup, imgMsg)
        logger.info(`定时推送成功 → 群 ${config.scheduleTargetGroup}`)
      }
    } catch (err: any) {
      logger.error('定时推送异常:', err)
    }
  }

  const delay = nextTrigger()
  logger.info(`定时推送已启用 → 每日 ${config.scheduleHour}:${String(config.scheduleMinute).padStart(2, '0')} → 群 ${config.scheduleTargetGroup}（${Math.round(delay / 60000)} 分钟后首次触发）`)
  ctx.setTimeout(() => {
    run()
    ctx.setInterval(run, msPerDay)
  }, delay)
}

function startAnnouncePolling(ctx: Context, service: PicponyService, config: Cfg) {
  const versionPath = resolve(ctx.baseDir, 'data', 'picpony-announce-version.txt')
  const dir = dirname(versionPath)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })

  function readVersion(): string {
    try { return readFileSync(versionPath, 'utf-8').trim() } catch { return '' }
  }
  function writeVersion(v: string) {
    writeFileSync(versionPath, v, 'utf-8')
  }

  const check = async () => {
    try {
      const result = await service.getAnnouncement()
      if (!result.success || !result.announcement) return
      const { version } = result.announcement
      const prev = readVersion()
      if (version && version !== prev) {
        writeVersion(version)
        if (prev) {
          const base64 = await service.renderAnnouncementCard(result.announcement)
          const imgMsg = [{ type: 'image', data: { file: `base64://${base64}` } }]
          const bot = ctx.bots[0] as any
          if (bot) {
            await bot.internal.sendGroupMsg(config.announceTargetGroup, imgMsg)
            logger.info(`公告推送成功: ${version} → 群 ${config.announceTargetGroup}`)
          }
        } else {
          logger.info(`公告版本初始化: ${version}`)
        }
      }
    } catch (err: any) {
      logger.error('公告检测异常:', err)
    }
  }

  check()
  ctx.setInterval(check, config.announceInterval * 60 * 1000)
  logger.info(`公告检测已启用 → 每 ${config.announceInterval} 分钟检测一次 → 群 ${config.announceTargetGroup}`)
}
