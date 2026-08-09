import { Context, Logger } from 'koishi'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { Config, GetUserResponse, UserInfo, DevPasswordResponse, AnnouncementResponse, Announcement, DictionaryResponse, LeaderboardEntry } from './types'

const logger = new Logger('picpony-ess')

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
