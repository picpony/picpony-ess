import { Context, Schema, Logger } from 'koishi'
import type { Config as Cfg } from './types'
import { DEFAULT_API_BASE } from './api'
import { PicponyService } from './service'
import { registerCommands } from './commands'
import { scheduleDaily, startAnnouncePolling } from './schedule'
import { registerShareParser } from './share'

const logger = new Logger('picpony-ess')

export const name = 'picpony-ess'
export const inject = ['http']

export type { UserInfo } from './types'
export { PicponyService } from './service'

export const Config: Schema<Cfg> = Schema.intersect([
  Schema.object({
    baseUrl: Schema.string()
      .default(DEFAULT_API_BASE)
      .description('PicPony API v1 根地址（含 /api/v1），仅填写可信站点。'),
    token: Schema.string()
      .role('secret')
      .description('新站登录会话的 token（Local Storage → user_info）；仅查询登录状态和维护码时需要。'),
    authBind: Schema.string()
      .role('secret')
      .description('同一会话的 auth_bind Cookie 值，无需填写其他 Cookie。'),
    csrfToken: Schema.string()
      .role('secret')
      .description('可选：同一会话的 user_info.csrfToken。留空时首次获取维护码前自动申请。'),
  }),
  Schema.object({
    scheduleEnabled: Schema.boolean().default(false).description('启用每日定时推送开发者维护码（仅指定可信群）'),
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
    shareRelayUrl: Schema.string()
      .default('https://picpony.top/api/relay')
      .description('Derpibooru 匿名 API 中继地址（留空则直连）'),
    shareRenderMode: Schema.union([
      Schema.const('card' as const).description('先发预览图，再单独发送信息卡片（需 Puppeteer）'),
      Schema.const('text' as const).description('预览图 + 文本信息'),
    ])
      .default('card')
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
  ctx.set('picpony', service)

  ctx.inject(['puppeteer'], (ctx) => {
    service.puppeteer = ctx.puppeteer
    ctx.on('dispose', () => { service.puppeteer = null })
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
