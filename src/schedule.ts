import { Context, Logger } from 'koishi'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs'
import { resolve, dirname } from 'path'
import type { Config } from './types'
import { PicponyService } from './service'

const logger = new Logger('picpony-ess')

export function scheduleDaily(ctx: Context, service: PicponyService, config: Config) {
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

export function startAnnouncePolling(ctx: Context, service: PicponyService, config: Config) {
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
