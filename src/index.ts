import { Context, Schema, Logger } from 'koishi'
import type { Config as Cfg } from './types'
import { PicponyService } from './service'
import { registerCommands } from './commands'
import { scheduleDaily, startAnnouncePolling } from './schedule'
import { registerShareParser } from './share'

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
  Schema.object({
    shareParseEnabled: Schema.boolean()
      .default(true)
      .description('启用自动解析 PicPony 图片分享链接（https://(*.)picpony.top/s/xxx）'),
    shareApiBase: Schema.string()
      .default('https://api.picpony.top/api/v1')
      .description('PicPony v1 API 地址（用于解析分享链接与查询标签翻译）'),
    shareRelayUrl: Schema.string()
      .default('https://cdn.picpony.top/relay')
      .description('Derpibooru API 中继地址（留空则跳过中继）'),
    shareRenderMode: Schema.union([
      Schema.const('text' as const).description('原图 + 文本信息'),
      Schema.const('card' as const).description('渲染信息卡片 (需 Puppeteer)'),
    ])
      .default('text')
      .description('分享链接解析输出模式'),
    shareTargetGroups: Schema.array(Schema.string())
      .default([])
      .description('仅在指定群聊启用（留空表示所有群聊与私聊均启用）'),
    shareBlockedTags: Schema.array(Schema.string())
      .default(['explicit', 'questionable', 'grimdark', 'grotesque'])
      .description('包含这些标签时隐藏图片预览（防误发敏感/违规图）'),
    shareMaxTags: Schema.number()
      .min(0)
      .max(30)
      .default(10)
      .description('展示的常规标签最大数量'),
  }),
])

export function apply(ctx: Context, config: Cfg) {
  const service = new PicponyService(ctx, config)
  ctx.picpony = service

  // DI 容器异步就绪后注入 puppeteer，避免 Proxy 拦截 + 时序问题
  ctx.inject(['puppeteer'], (ctx) => {
    service.puppeteer = ctx.puppeteer
  })

  registerCommands(ctx, service)

  if (config.shareParseEnabled) {
    registerShareParser(ctx, service, config)
  }

  logger.info('PicPony ESS 已加载')

  if (config.scheduleEnabled && config.scheduleTargetGroup) {
    scheduleDaily(ctx, service, config)
  }

  if (config.announceEnabled && config.announceTargetGroup) {
    startAnnouncePolling(ctx, service, config)
  }
}
