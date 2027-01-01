import { Context, Logger } from 'koishi'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ApiError, PicponyClient } from './api'
import type {
  Config,
  UserInfo,
  Announcement,
  DictionaryStats,
  ShareLinkInfo,
  DerpiImageInfo,
  TagTranslationsResult,
  DownloadedImage,
  ShareCardData,
} from './types'
import { detectImageMime, escapeHtml, formatDateYmd, tagTranslationKey } from './utils'

const logger = new Logger('picpony-ess')
const SHARE_ID_RE = /^[A-Za-z0-9_-]{16,64}$/
const SITE_ORIGIN = 'https://picpony.top'
const DEFAULT_MAX_IMAGE_BYTES = 10 * 1024 * 1024

declare module 'koishi' {
  interface Context {
    picpony: PicponyService
    puppeteer: {
      render(html: string): Promise<unknown>
    }
  }
}

export class PicponyService {
  puppeteer: Context['puppeteer'] | null = null
  private readonly api: PicponyClient
  private readonly relay: string

  constructor(private readonly ctx: Context, config: Config) {
    this.api = new PicponyClient(ctx.http, config)
    this.relay = config.shareRelayUrl?.trim() || ''
  }

  get baseUrl(): string {
    return this.api.baseUrl
  }

  avatarUrl(avatar: string | null): string {
    if (!avatar) return ''
    if (/^https?:\/\//i.test(avatar)) return avatar
    const path = avatar.replace(/^\/+/, '')
    const prefix = 'api/v1/'
    return path.startsWith(prefix) ? `${this.baseUrl}/${path.slice(prefix.length)}` : ''
  }

  async getUser(): Promise<UserInfo> {
    const { user } = await this.api.request<{ user: UserInfo }>('/me', { auth: true })
    if (!Number.isSafeInteger(user?.id) || typeof user.username !== 'string' || typeof user.role !== 'string') {
      throw new ApiError('用户资料格式不正确')
    }
    return user
  }

  async getDeveloperPassword(): Promise<string> {
    const { password } = await this.api.request<{ password: string }>(
      '/admin/developer-access/password/revelations',
      { auth: true, json: {} },
    )
    if (typeof password !== 'string' || !/^[0-9]{8}$/.test(password)) throw new ApiError('维护码格式不正确')
    return password
  }

  async getAnnouncement(): Promise<Announcement | null> {
    const { announcement } = await this.api.request<{ announcement: Announcement | null }>('/announcements/latest')
    if (announcement === null) return null
    if (!announcement || typeof announcement.title !== 'string' || typeof announcement.content !== 'string'
      || typeof announcement.version !== 'string' || typeof announcement.created_at !== 'string') {
      throw new ApiError('公告格式不正确')
    }
    return announcement
  }

  async getLeaderboard(): Promise<DictionaryStats> {
    // 公开列表首页的统计包含前十名和全库进度，无需再拉取完整贡献榜。
    const { stats } = await this.api.request<{ stats: DictionaryStats }>('/dictionary/tags?page=1&limit=1')
    if (!Number.isSafeInteger(stats?.total) || !Number.isSafeInteger(stats.translated)
      || !Array.isArray(stats.leaderboard)
      || !stats.leaderboard.every(e => typeof e?.username === 'string' && Number.isSafeInteger(e.count))) {
      throw new ApiError('词库统计格式不正确')
    }
    return stats
  }

  private async render(template: string, fields: Record<string, string>): Promise<string> {
    if (!this.puppeteer) throw new Error('Puppeteer 服务尚未就绪')
    const file = resolve(__dirname, '..', 'src', 'templates', `${template}.html`)
    const html = readFileSync(file, 'utf8').replace(/\{\{(\w+)\}\}/g, (_, key) => fields[key] ?? '')
    const result = await this.puppeteer.render(html)
    if (Buffer.isBuffer(result)) return result.toString('base64')
    const match = String(result).match(/base64,([A-Za-z0-9+/=]+)/)
    if (!match) throw new Error('未收到 Puppeteer 图片')
    return match[1]
  }

  async renderRankCard({ leaderboard, total, translated }: DictionaryStats): Promise<string> {
    const rows = leaderboard.map((e, i) => {
      const colors = ['#f59e0b', '#94a3b8', '#d97706']
      const medalSvg = i < 3
        ? `<svg class="medal-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="${colors[i]}" stroke="${colors[i]}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="7"/><polyline points="8.21 13.89 7 23 12 20 17 23 15.79 13.88"/></svg>`
        : `${i + 1}`
      return `<div class="row"><span class="rank">${medalSvg}</span><span class="name">${escapeHtml(e.username)}</span><span class="count">${e.count}</span></div>`
    }).join('')
    return this.render('rank', {
      rows,
      pct: total > 0 ? (translated / total * 100).toFixed(1) : '0.0',
      translated: translated.toLocaleString(),
      total: total.toLocaleString(),
    })
  }

  async renderAnnouncementCard(ann: Announcement): Promise<string> {
    return this.render('announce', {
      title: escapeHtml(ann.title),
      content: escapeHtml(ann.content),
      date: formatDateYmd(ann.created_at),
      version: escapeHtml(ann.version),
    })
  }

  async renderHelpCard(cmds: { name: string; description: string }[]): Promise<string> {
    const rows = cmds.map(c =>
      `<div class="row"><span class="cmd">${escapeHtml(c.name)}</span><span class="desc">${escapeHtml(c.description)}</span></div>`
    ).join('')
    return this.render('help', { rows })
  }

  async renderPasswordCard(password: string): Promise<string> {
    return this.render('code', { password: escapeHtml(password) })
  }

  async resolveShareLink(shareId: string): Promise<ShareLinkInfo | null> {
    if (!SHARE_ID_RE.test(shareId)) return null
    try {
      const link = await this.api.request<ShareLinkInfo>(`/share-links/${shareId}`)
      if (link.share_id !== shareId || typeof link.target_url !== 'string' || typeof link.preview_status !== 'string') {
        throw new ApiError('分享链接格式不正确')
      }
      return link
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return null
      throw err
    }
  }

  async getDerpiImage(imageId: number): Promise<DerpiImageInfo | null> {
    if (!Number.isSafeInteger(imageId) || imageId <= 0) return null
    const path = `/api/v1/json/images/${imageId}`
    const { relay } = this
    try {
      const url = new URL(relay || `https://trixiebooru.org${path}`)
      if (relay) url.searchParams.set('url', `https://derpibooru.org${path}`)
      const { image } = await this.ctx.http.get<{ image: DerpiImageInfo }>(url.href, {
        timeout: 10_000,
        redirect: 'error',
        responseType: 'json',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'PicPony-ESS/1.0',
          ...(relay && { Origin: SITE_ORIGIN, Referer: `${SITE_ORIGIN}/` }),
        },
      })
      if (image?.id !== imageId || !Array.isArray(image.tags) || !image.tags.every(tag => typeof tag === 'string')) {
        return null
      }
      return image
    } catch {
      logger.debug(`无法获取图片 #${imageId} 的信息`)
      return null
    }
  }

  async getTagTranslations(tags: string[]): Promise<TagTranslationsResult> {
    const keys = [...new Set(tags.map(tagTranslationKey).filter(Boolean))].slice(0, 5000)
    if (!keys.length) return { translations: {}, categories: {} }
    try {
      const data = await this.api.request<TagTranslationsResult>('/dictionary/translations', { json: { tags: keys } })
      if (data.translations && data.categories && typeof data.translations === 'object' && typeof data.categories === 'object') {
        return data
      }
    } catch {
      logger.debug('查译失败，使用原始标签')
    }
    return { translations: {}, categories: {} }
  }

  async downloadImageBuffer(
    candidates: string[],
    maxBytes = DEFAULT_MAX_IMAGE_BYTES,
  ): Promise<DownloadedImage | null> {
    for (const url of new Set(candidates)) {
      try {
        const raw = await this.ctx.http.get(url, {
          responseType: 'arraybuffer',
          timeout: 12_000,
          redirect: 'error',
          headers: {
            'User-Agent': 'PicPony-ESS/1.0',
          },
        })
        const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer)
        if (buffer.length < 64 || buffer.length > maxBytes) continue
        const mime = detectImageMime(buffer)
        if (!mime) continue
        return { buffer, mime, url }
      } catch {
        logger.debug('图片下载失败，尝试下一个预览尺寸')
      }
    }
    return null
  }

  async renderShareCard(card: ShareCardData): Promise<string> {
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
    if (card.blockedReason || !card.imageDataUri || !card.specs) {
      footerLines.push(`<div class="meta-line">链接：${escapeHtml(card.targetUrl)}</div>`)
    }

    return this.render('share', {
      imageId: String(card.imageId),
      ratingBadges,
      mediaBlock,
      tagSections: chipSections.join(''),
      statsBlock,
      descriptionBlock,
      footerLines: footerLines.join(''),
    })
  }
}
