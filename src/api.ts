import type { HTTP } from 'koishi'
import type { Config } from './types'

export const DEFAULT_API_BASE = 'https://api.picpony.top/api/v1'

function apiBase(value?: string): string {
  const url = new URL(value?.trim() || DEFAULT_API_BASE)
  const path = url.pathname.replace(/\/+$/, '')
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((!local && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash
    || (path && !path.endsWith('/api/v1'))) {
    throw new Error('请将 baseUrl 设置为可信的 PicPony HTTPS API 地址（含 /api/v1）')
  }
  return url.origin + (path || '/api/v1')
}

export class ApiError extends Error {
  constructor(message: string, readonly status?: number, readonly code?: string) {
    super(message)
  }
}

function requestError(err: unknown): ApiError {
  const { response, code } = (err ?? {}) as HTTP.Error
  const status = response?.status
  let data = response?.data
  if (typeof data === 'string') {
    try { data = JSON.parse(data) } catch { data = null }
  }
  const detail = data?.error
  if (typeof detail?.code === 'string' && typeof detail.message === 'string') {
    return new ApiError(detail.message, status, detail.code)
  }
  if (code === 'ETIMEDOUT') return new ApiError('PicPony 请求超时')
  if (err instanceof SyntaxError) return new ApiError('PicPony 返回了无效的 JSON')
  // 不把请求头、代理错误页或原始异常交给聊天消息和日志。
  return new ApiError(status ? `PicPony 请求失败（HTTP ${status}）` : '无法连接 PicPony', status)
}

interface RequestOptions {
  auth?: boolean
  json?: Record<string, unknown>
}

export class PicponyClient {
  readonly baseUrl: string
  private readonly token: string
  private readonly binding: string
  private csrf?: Promise<string>

  constructor(private readonly http: HTTP, config: Config) {
    this.baseUrl = apiBase(config.baseUrl)
    this.token = config.token?.trim().replace(/^Bearer\s+/i, '') || ''
    this.binding = config.authBind?.trim().replace(/^auth_bind=/, '') || ''
    if (config.csrfToken?.trim()) this.csrf = Promise.resolve(config.csrfToken.trim())
  }

  private getCsrf(): Promise<string> {
    // 新站每次读取都会轮换会话 CSRF；并发请求必须共用同一次刷新。
    return this.csrf ??= this.request<{ csrf_token: string }>('/auth/csrf', { auth: true })
      .then(({ csrf_token }) => {
        if (typeof csrf_token !== 'string' || !csrf_token) throw new ApiError('未能获取 CSRF 令牌')
        return csrf_token
      })
      .catch((error) => {
        this.csrf = undefined
        throw error
      })
  }

  async request<T>(path: string, { auth, json }: RequestOptions = {}): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json', 'User-Agent': 'PicPony-ESS/1.0' }
    if (auth) {
      if (!this.token || !this.binding || /[;\s]/.test(this.binding)) {
        throw new ApiError('请在插件配置中填写同一会话的 Token 和 auth_bind 值')
      }
      headers.Authorization = `Bearer ${this.token}`
      headers.Cookie = `auth_bind=${this.binding}`
    }
    if (json) headers['Content-Type'] = 'application/json'

    const url = this.baseUrl + path
    for (let attempt = 0; ; attempt++) {
      const csrf = auth && json ? this.getCsrf() : undefined
      if (csrf) headers['X-CSRF-Token'] = await csrf
      const options = { headers: { ...headers }, timeout: 15_000, redirect: 'error', responseType: 'json' } as const
      try {
        const data = json
          ? await this.http.post(url, json, options)
          : await this.http.get(url, options)
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ApiError('PicPony 返回格式不正确')
        return data as T
      } catch (err) {
        if (err instanceof ApiError) throw err
        const error = requestError(err)
        // 仅这个拒绝发生在写入处理之前；超时、断连等结果不明时禁止重发。
        if (!csrf || error.status !== 403 || error.code !== 'CSRF_MISMATCH') throw error
        if (this.csrf === csrf) this.csrf = undefined
        if (attempt > 0) throw error
      }
    }
  }
}
