import { Context, Logger } from 'koishi'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs'
import { resolve, dirname } from 'path'
import type { Config } from './types'
import type { PicponyService } from './service'
import { ApiError } from './api'
import { announcementMessage, passwordMessage } from './commands'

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
      const bot = ctx.bots[0]
      if (!bot) return
      await bot.sendMessage(config.scheduleTargetGroup, await passwordMessage(service))
      logger.info(`定时推送成功 → 群 ${config.scheduleTargetGroup}`)
    } catch (err) {
      logger.warn('维护码推送失败：%s', err instanceof ApiError ? err.message : '无法生成或发送卡片')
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

  let checking = false
  const check = async () => {
    if (checking) return
    checking = true
    try {
      const announcement = await service.getAnnouncement()
      if (!announcement) return
      const version = announcement.version.trim()
      const prev = readVersion()
      if (!version || version === prev) return
      if (prev) {
        const bot = ctx.bots[0]
        if (!bot) return
        await bot.sendMessage(config.announceTargetGroup, await announcementMessage(service, announcement))
        logger.info(`公告推送成功: ${version} → 群 ${config.announceTargetGroup}`)
      } else {
        logger.info(`公告版本初始化: ${version}`)
      }
      writeVersion(version)
    } catch (err) {
      logger.warn('公告检测失败：%s', err instanceof ApiError ? err.message : '无法处理或发送公告')
    } finally {
      checking = false
    }
  }

  check()
  ctx.setInterval(check, config.announceInterval * 60 * 1000)
  logger.info(`公告检测已启用 → 每 ${config.announceInterval} 分钟检测一次 → 群 ${config.announceTargetGroup}`)
}
