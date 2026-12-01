import { Context, Logger } from 'koishi'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import {
  Config,
  GetUserResponse,
  UserInfo,
  DevPasswordResponse,
  AnnouncementResponse,
  Announcement,
  DictionaryResponse,
  LeaderboardEntry,
  ShareLinkInfo,
  DerpiImageInfo,
  TagTranslationsResult,
  DownloadedImage,
  ShareCardData,
} from './types'
import {
  detectImageMime,
  escapeHtml,
  parseSharePreviewHtml,
  tagTranslationKey,
} from './utils'

const logger = new Logger('picpony-ess')

const DEFAULT_SHARE_API_BASE = 'https://api.picpony.top/api/v1'
const SHARE_ID_RE = /^[A-Za-z0-9_-]{16,64}$/
const DERPI_API_WORKER_BASE = 'https://picponyapi.147052.xyz/?url='
const SITE_ORIGIN = 'https://picpony.top'
const DEFAULT_MAX_IMAGE_BYTES = 10 * 1024 * 1024

function getHttpStatus(err: any): number | undefined {
  const status = err?.response?.status ?? err?.status
  return typeof status === 'number' ? status : undefined
}

function dedupe(items: string[]): string[] {
  return [...new Set(items.filter(Boolean))]
}

declare module 'koishi' {
  interface Context {
    picpony: PicponyService
    puppeteer: {
      render(html: string): Promise<Buffer>
    }
  }
}

export class PicponyService {
  puppeteer: any = null

  constructor(
    private ctx: Context,
    private config: Config,
  ) {}

  get token(): string | null {
    return this.config.token || null
  }

  get isLogin(): boolean {
    return !!(this.config.token && this.config.cookie)
  }

  get assetBase(): string {
    return this.config.baseUrl.replace(/\/?api\.php\/?$/, '')
  }

  get shareApiBase(): string {
    const raw = (this.config.shareApiBase || DEFAULT_SHARE_API_BASE).trim()
    return (raw || DEFAULT_SHARE_API_BASE).replace(/\/+$/, '')
  }

  getAuthHeaders(): Record<string, string> {
    const headers: Record<string, string> = {}
    if (this.config.token) {
      headers['Authorization'] = `Bearer ${this.config.token}`
    }
    return headers
  }

  private getRequestConfig(extraHeaders?: Record<string, string>) {
    const headers: Record<string, string> = {
      ...this.getAuthHeaders(),
      ...extraHeaders,
    }
    if (this.config.cookie) {
      headers['Cookie'] = this.config.cookie
    }
    return { headers }
  }

  async getUser(): Promise<{ success: boolean; user?: UserInfo; error?: string }> {
    if (!this.config.token) return { success: false, error: '未配置 Token' }
    if (!this.config.cookie) return { success: false, error: '未配置 Cookie' }

    try {
      const res = await this.ctx.http.get(
        `${this.config.baseUrl}?action=get_user`,
        this.getRequestConfig(),
      )
      const data: GetUserResponse = typeof res === 'string' ? JSON.parse(res) : res
      if (data.success && data.user) return { success: true, user: data.user }
      return { success: false, error: data.error || '获取用户信息失败' }
    } catch (err: any) {
      return { success: false, error: this.parseError(err, 'get_user') }
    }
  }

  async getDeveloperPassword(): Promise<{ success: boolean; password?: string; error?: string }> {
    if (!this.config.token) return { success: false, error: '未配置 Token' }
    if (!this.config.cookie) return { success: false, error: '未配置 Cookie' }

    try {
      const res = await this.ctx.http.get(
        `${this.config.baseUrl}?action=admin_get_developer_password`,
        this.getRequestConfig(),
      )
      const data: DevPasswordResponse = typeof res === 'string' ? JSON.parse(res) : res
      if (data.success) return { success: true, password: data.password }
      return { success: false, error: data.error || '获取失败' }
    } catch (err: any) {
      return { success: false, error: this.parseError(err, 'getDeveloperPassword') }
    }
  }

  async getAnnouncement(): Promise<{ success: boolean; announcement?: Announcement; error?: string }> {
    if (!this.config.token) return { success: false, error: '未配置 Token' }
    if (!this.config.cookie) return { success: false, error: '未配置 Cookie' }

    try {
      const res = await this.ctx.http.get(
        `${this.config.baseUrl}?action=get_announcement`,
        this.getRequestConfig(),
      )
      const data: AnnouncementResponse = typeof res === 'string' ? JSON.parse(res) : res
      if (data.success && data.announcement) return { success: true, announcement: data.announcement }
      return { success: false, error: data.error || '获取公告失败' }
    } catch (err: any) {
      return { success: false, error: this.parseError(err, 'get_announcement') }
    }
  }

  async getLeaderboard(): Promise<{ success: boolean; entries?: LeaderboardEntry[]; total?: number; translated?: number; error?: string }> {
    if (!this.config.token) return { success: false, error: '未配置 Token' }
    if (!this.config.cookie) return { success: false, error: '未配置 Cookie' }

    try {
      const res = await this.ctx.http.get(
        `${this.config.baseUrl}?action=get_dictionary&page=1&limit=1`,
        this.getRequestConfig(),
      )
      const data: DictionaryResponse = typeof res === 'string' ? JSON.parse(res) : res
      if (data.stats?.leaderboard) {
        return { success: true, entries: data.stats.leaderboard, total: data.stats.total, translated: data.stats.translated }
      }
      return { success: false, error: '获取排行榜失败' }
    } catch (err: any) {
      return { success: false, error: this.parseError(err, 'get_dictionary') }
    }
  }

  async renderRankCard(entries: LeaderboardEntry[], total: number, translated: number): Promise<string> {
    if (!this.puppeteer) throw new Error('Puppeteer 服务尚未就绪，请稍后重试')
    const templatePath = resolve(__dirname, '..', 'src', 'templates', 'rank.html')
    let html = readFileSync(templatePath, 'utf-8')
    const rows = entries.map((e, i) => {
      const colors = ['#f59e0b', '#94a3b8', '#d97706']
      const medalSvg = i < 3
        ? `<svg class="medal-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="${colors[i]}" stroke="${colors[i]}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="7"/><polyline points="8.21 13.89 7 23 12 20 17 23 15.79 13.88"/></svg>`
        : `${i + 1}`
      return `<div class="row"><span class="rank">${medalSvg}</span><span class="name">${e.username}</span><span class="count">${e.count}</span></div>`
    }).join('')
    html = html.replace('{{rows}}', rows)
    const pct = total > 0 ? (translated / total * 100).toFixed(1) : '0.0'
    html = html.replace(/\{\{pct\}\}/g, pct)
    html = html.replace('{{translated}}', translated.toLocaleString())
    html = html.replace('{{total}}', total.toLocaleString())
    const result = await this.puppeteer.render(html)
    if (Buffer.isBuffer(result)) return result.toString('base64')
    const match = String(result).match(/base64,([^"]+)/)
    return match ? match[1] : ''
  }

  async renderAnnouncementCard(ann: Announcement): Promise<string> {
    if (!this.puppeteer) throw new Error('Puppeteer 服务尚未就绪，请稍后重试')
    const templatePath = resolve(__dirname, '..', 'src', 'templates', 'announce.html')
    const html = readFileSync(templatePath, 'utf-8')
      .replace('{{title}}', ann.title)
      .replace('{{content}}', ann.content)
      .replace('{{date}}', ann.date)
      .replace('{{version}}', ann.version)
    const result = await this.puppeteer.render(html)
    if (Buffer.isBuffer(result)) return result.toString('base64')
    const match = String(result).match(/base64,([^"]+)/)
    return match ? match[1] : ''
  }

  async renderHelpCard(cmds: { name: string; description: string }[]): Promise<string> {
    if (!this.puppeteer) throw new Error('Puppeteer 服务尚未就绪，请稍后重试')
    const templatePath = resolve(__dirname, '..', 'src', 'templates', 'help.html')
    let html = readFileSync(templatePath, 'utf-8')
    const rows = cmds.map(c =>
      `<div class="row"><span class="cmd">${c.name}</span><span class="desc">${c.description}</span></div>`
    ).join('')
    html = html.replace('{{rows}}', rows)
    const result = await this.puppeteer.render(html)
    if (Buffer.isBuffer(result)) return result.toString('base64')
    const match = String(result).match(/base64,([^"]+)/)
    return match ? match[1] : ''
  }

  async renderPasswordCard(password: string): Promise<string> {
    if (!this.puppeteer) throw new Error('Puppeteer 服务尚未就绪，请稍后重试')
    const templatePath = resolve(__dirname, '..', 'src', 'templates', 'code.html')
    const html = readFileSync(templatePath, 'utf-8').replace('{{password}}', password)
    const result = await this.puppeteer.render(html)
    // puppeteer.render 可能返回 Buffer 也可能返回 HTML 字符串，兼容处理
    if (Buffer.isBuffer(result)) {
      return result.toString('base64')
    }
    const match = String(result).match(/base64,([^"]+)/)
    return match ? match[1] : ''
  }

  async resolveShareLink(shareId: string, matchedHost?: string): Promise<ShareLinkInfo | null> {
    if (!SHARE_ID_RE.test(shareId)) return null
    const host = (matchedHost || 'picpony.top').toLowerCase()
    const encodedId = encodeURIComponent(shareId)
    const isCanonical = host === 'picpony.top' || host === 'www.picpony.top' || host === 'api.picpony.top'

    const candidates = dedupe(
      isCanonical
        ? [
            `${this.shareApiBase}/share-links/${encodedId}`,
            host !== 'api.picpony.top' ? `https://${host}/api/v1/share-links/${encodedId}` : '',
          ]
        : [
            `https://${host}/api/v1/share-links/${encodedId}`,
            `${this.shareApiBase}/share-links/${encodedId}`,
          ],
    )

    let saw404 = false
    let sawError = false

    for (const url of candidates) {
      try {
        const res = await this.ctx.http.get(url, {
          timeout: 10_000,
          headers: {
            Accept: 'application/json',
            'User-Agent': 'PicPony-ESS/1.0',
          },
        })
        const data = typeof res === 'string' ? JSON.parse(res) : res
        if (data && typeof data === 'object' && typeof data.share_id === 'string' && typeof data.target_path === 'string') {
          return data as ShareLinkInfo
        }
        sawError = true
      } catch (err: any) {
        const status = getHttpStatus(err)
        if (status === 404) {
          saw404 = true
          continue
        }
        sawError = true
        logger.debug(`share-links 请求失败 (${url}):`, err?.message || err)
      }
    }

    if (saw404 && !sawError) return null

    // 兜底：若 JSON 接口均不可达，尝试读取 /s/{shareId} 预览页的 OG 元数据
    try {
      const fallbackHost = host === 'api.picpony.top' ? 'picpony.top' : host
      const origin = `https://${fallbackHost}`
      const html = await this.ctx.http.get(`${origin}/s/${encodedId}`, {
        responseType: 'text',
        timeout: 10_000,
        headers: {
          Accept: 'text/html,application/xhtml+xml',
          'User-Agent': 'PicPony-ESS/1.0',
        },
      })
      if (typeof html === 'string') {
        return parseSharePreviewHtml(html, shareId, origin)
      }
    } catch (err: any) {
      logger.debug(`share 页面降级解析失败 (${shareId}):`, err?.message || err)
    }

    return null
  }

  async getDerpiImage(imageId: number, matchedHost?: string): Promise<DerpiImageInfo | null> {
    if (!Number.isSafeInteger(imageId) || imageId <= 0) return null
    const derpiUrl = `https://derpibooru.org/api/v1/json/images/${imageId}`
    const encodedTarget = encodeURIComponent(derpiUrl)
    const relayBase = (this.config.shareRelayUrl || '').trim().replace(/\?.*$/, '')
    const host = matchedHost && matchedHost.toLowerCase() !== 'api.picpony.top'
      ? matchedHost.toLowerCase()
      : 'picpony.top'

    const attempts: { url: string; headers: Record<string, string> }[] = []
    if (relayBase) {
      attempts.push({
        url: `${relayBase}?url=${encodedTarget}`,
        headers: {
          Origin: SITE_ORIGIN,
          Referer: `${SITE_ORIGIN}/`,
          Accept: 'application/json',
          'User-Agent': 'PicPony/1.0',
        },
      })
    }
    attempts.push(
      {
        url: `https://${host}/api/relay?url=${encodedTarget}`,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'PicPony/1.0',
        },
      },
      {
        url: `${DERPI_API_WORKER_BASE}${encodedTarget}`,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'PicPony/1.0',
        },
      },
      {
        url: derpiUrl,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'PicPony/1.0',
        },
      },
    )

    for (const attempt of attempts) {
      try {
        const res = await this.ctx.http.get(attempt.url, {
          timeout: 10_000,
          headers: attempt.headers,
        })
        const data = typeof res === 'string' ? JSON.parse(res) : res
        if (data?.image && typeof data.image === 'object' && typeof data.image.id === 'number') {
          return data.image as DerpiImageInfo
        }
      } catch (err: any) {
        const status = getHttpStatus(err)
        if (status === 404) return null
        logger.debug(`Derpibooru 图片信息获取失败 (${attempt.url}):`, err?.message || err)
      }
    }

    return null
  }

  async getTagTranslations(tags: string[], matchedHost?: string): Promise<TagTranslationsResult> {
    const keys = [...new Set(tags.map(tagTranslationKey).filter(Boolean))].slice(0, 200)
    if (keys.length === 0) return { translations: {}, categories: {} }

    const host = (matchedHost || 'picpony.top').toLowerCase()
    const isCanonical = host === 'picpony.top' || host === 'www.picpony.top' || host === 'api.picpony.top'
    const endpoints = dedupe(
      isCanonical
        ? [`${this.shareApiBase}/dictionary/translations`]
        : [
            `https://${host}/api/v1/dictionary/translations`,
            `${this.shareApiBase}/dictionary/translations`,
          ],
    )

    for (const url of endpoints) {
      try {
        const res = await this.ctx.http.post(
          url,
          { tags: keys },
          {
            timeout: 5_000,
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
              'User-Agent': 'PicPony-ESS/1.0',
            },
          },
        )
        const data = typeof res === 'string' ? JSON.parse(res) : res
        if (data && typeof data === 'object' && data.translations && typeof data.translations === 'object') {
          return {
            translations: data.translations as Record<string, string>,
            categories: (data.categories && typeof data.categories === 'object'
              ? data.categories
              : {}) as Record<string, string>,
          }
        }
      } catch (err: any) {
        logger.debug(`标签翻译查询失败 (${url}):`, err?.message || err)
      }
    }

    return { translations: {}, categories: {} }
  }

  async downloadImageBuffer(
    candidates: string[],
    maxBytes = DEFAULT_MAX_IMAGE_BYTES,
  ): Promise<DownloadedImage | null> {
    for (const url of dedupe(candidates)) {
      try {
        const raw = await this.ctx.http.get(url, {
          responseType: 'arraybuffer',
          timeout: 12_000,
          headers: {
            'User-Agent': 'PicPony-ESS/1.0',
          },
        })
        const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer)
        if (buffer.length < 64 || buffer.length > maxBytes) continue
        const mime = detectImageMime(buffer)
        if (!mime) continue
        return { buffer, mime, url }
      } catch (err: any) {
        logger.debug(`图片下载失败 (${url}):`, err?.message || err)
      }
    }
    return null
  }

  async renderShareCard(card: ShareCardData): Promise<string> {
    if (!this.puppeteer) throw new Error('Puppeteer 服务尚未就绪，请稍后重试')
    const templatePath = resolve(__dirname, '..', 'src', 'templates', 'share.html')
    let html = readFileSync(templatePath, 'utf-8')

    const ratingBadges = card.ratings
      .map((r) => `<span class="badge tone-${escapeHtml(r.tone)}">${escapeHtml(r.label)}</span>`)
      .join('')

    let mediaBlock = ''
    if (card.imageDataUri) {
      const mediaBadge = card.mediaBadge
        ? `<span class="media-badge">${escapeHtml(card.mediaBadge)}</span>`
        : ''
      mediaBlock = `<div class="media-wrap"><img class="artwork" src="${escapeHtml(card.imageDataUri)}" alt="PicPony #${card.imageId}" />${mediaBadge}</div>`
    } else if (card.blockedReason) {
      mediaBlock = `<div class="blocked-box">${escapeHtml(card.blockedReason)}</div>`
    }

    const chipSections: string[] = []
    if (card.artists.length > 0) {
      const chips = card.artists
        .map((a) => `<span class="chip chip-artist">${escapeHtml(a)}</span>`)
        .join('')
      chipSections.push(`<div class="tag-row"><span class="tag-key">画师</span><div class="chips">${chips}</div></div>`)
    }
    if (card.ocs.length > 0) {
      const chips = card.ocs
        .map((o) => `<span class="chip chip-oc">${escapeHtml(o)}</span>`)
        .join('')
      chipSections.push(`<div class="tag-row"><span class="tag-key">OC</span><div class="chips">${chips}</div></div>`)
    }
    if (card.characters.length > 0) {
      const chips = card.characters
        .map((c) => `<span class="chip chip-character">${escapeHtml(c)}</span>`)
        .join('')
      chipSections.push(`<div class="tag-row"><span class="tag-key">角色</span><div class="chips">${chips}</div></div>`)
    }
    if (card.tags.length > 0) {
      const chips = card.tags
        .map((t) => `<span class="chip">${escapeHtml(t)}</span>`)
        .join('')
      const extra = card.extraTagCount > 0 ? `<span class="chip chip-more">+${card.extraTagCount}</span>` : ''
      chipSections.push(`<div class="tag-row"><span class="tag-key">标签</span><div class="chips">${chips}${extra}</div></div>`)
    }

    let statsBlock = ''
    if (typeof card.score === 'number' && typeof card.upvotes === 'number' && typeof card.downvotes === 'number') {
      const totalVotes = card.upvotes + card.downvotes
      const upPct = totalVotes > 0 ? ((card.upvotes / totalVotes) * 100).toFixed(1) : '0'
      const downPct = totalVotes > 0 ? ((card.downvotes / totalVotes) * 100).toFixed(1) : '0'
      const metrics: string[] = [`评分 ${card.score}`]
      if (typeof card.faves === 'number') metrics.push(`收藏 ${card.faves}`)
      if (typeof card.commentCount === 'number' && card.commentCount > 0) metrics.push(`评论 ${card.commentCount}`)
      statsBlock = `
        <div class="stats-section">
          <div class="vote-row">
            <span class="vote-up">▲ ${card.upvotes}</span>
            <div class="vote-bar">
              <div class="vote-fill-up" style="width:${upPct}%"></div>
              <div class="vote-fill-down" style="width:${downPct}%"></div>
            </div>
            <span class="vote-down">▼ ${card.downvotes}</span>
          </div>
          <div class="metrics-row">${escapeHtml(metrics.join(' · '))}</div>
        </div>`
    }

    const descriptionBlock = card.description
      ? `<div class="desc">${escapeHtml(card.description)}</div>`
      : ''

    const footerLines: string[] = []
    if (card.specs) footerLines.push(`<div class="meta-line">${escapeHtml(card.specs)}</div>`)
    if (card.uploaderLine) footerLines.push(`<div class="meta-line">${escapeHtml(card.uploaderLine)}</div>`)
    if (card.sourceUrl) footerLines.push(`<div class="meta-line source">来源：${escapeHtml(card.sourceUrl)}</div>`)
    if (card.blockedReason || !card.specs) {
      footerLines.push(`<div class="meta-line">链接：${escapeHtml(card.targetUrl)}</div>`)
    }

    html = html
      .replace('{{imageId}}', () => String(card.imageId))
      .replace('{{ratingBadges}}', () => ratingBadges)
      .replace('{{mediaBlock}}', () => mediaBlock)
      .replace('{{tagSections}}', () => chipSections.join(''))
      .replace('{{statsBlock}}', () => statsBlock)
      .replace('{{descriptionBlock}}', () => descriptionBlock)
      .replace('{{footerLines}}', () => footerLines.join(''))

    const result = await this.puppeteer.render(html)
    if (Buffer.isBuffer(result)) return result.toString('base64')
    const match = String(result).match(/base64,([^"]+)/)
    return match ? match[1] : ''
  }

  private parseError(err: any, api: string): string {
    if (err?.response?.data) {
      const detail = typeof err.response.data === 'string'
        ? err.response.data
        : err.response.data?.error || JSON.stringify(err.response.data)
      return `API 返回: ${detail}`
    }
    logger.error(`${api} 请求异常:`, err)
    return `请求失败: ${err.message || '未知错误'}`
  }
}
