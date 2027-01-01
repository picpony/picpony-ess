export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  '#39': "'",
  '#039': "'",
  nbsp: ' ',
}

export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&(amp|lt|gt|quot|apos|#0?39|nbsp);/gi, (_, name: string) => HTML_ENTITIES[name.toLowerCase()] ?? '')
    .replace(/&#(\d+);/g, (_, code: string) => {
      const n = Number(code)
      return Number.isInteger(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const n = parseInt(hex, 16)
      return Number.isInteger(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''
    })
}

export function detectImageMime(buf: Buffer): string | null {
  if (buf.length < 12) return null
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return 'image/gif'
  }
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp'
  }
  return null
}

export function normalizeDerpiUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const expanded = trimmed.startsWith('//')
    ? `https:${trimmed}`
    : trimmed.startsWith('/')
      ? `https://derpibooru.org${trimmed}`
      : trimmed
  let parsed: URL
  try {
    parsed = new URL(expanded)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' || parsed.port || parsed.username || parsed.password) return null
  const host = parsed.hostname.toLowerCase()
  const allowed =
    host === 'derpicdn.net' ||
    host.endsWith('.derpicdn.net') ||
    host === 'derpibooru.org' ||
    host.endsWith('.derpibooru.org')
  return allowed ? parsed.href : null
}

/**
 * 与后端 share_links.rs / 前端 lib/videoFormat.ts 一致：
 * 仅将 Derpicdn 生成的 thumb*.webm 缩略图改写为 .gif（full.gif 在 Derpicdn 上返回 404）。
 */
export function rewriteDerpiWebmThumbToGif(rawUrl: string | null | undefined): string | null {
  const normalized = normalizeDerpiUrl(rawUrl)
  if (!normalized) return null
  const parsed = new URL(normalized)
  if (parsed.hostname.toLowerCase() !== 'derpicdn.net' || parsed.port !== '') return null
  if (!parsed.pathname.startsWith('/img/')) return null
  const slash = parsed.pathname.lastIndexOf('/')
  if (slash === -1) return null
  const prefix = parsed.pathname.slice(0, slash)
  const file = parsed.pathname.slice(slash + 1).toLowerCase()
  let gifFile: string | null = null
  if (file === 'thumb.webm') gifFile = 'thumb.gif'
  else if (file === 'thumb_small.webm') gifFile = 'thumb_small.gif'
  else if (file === 'thumb_tiny.webm') gifFile = 'thumb_tiny.gif'
  if (!gifFile) return null
  parsed.pathname = `${prefix}/${gifFile}`
  parsed.search = ''
  parsed.hash = ''
  return parsed.href
}

/** 画师和 OC 是独立词条，其他分类前缀不参与查译。 */
export function tagTranslationKey(raw: string): string {
  const tag = raw.trim().toLowerCase()
  if (/^(?:artist|oc)[:：]/.test(tag)) return tag
  return tag.slice(tag.indexOf(':') + 1).trim()
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  const total = Math.round(seconds)
  const mins = Math.floor(total / 60)
  const secs = total % 60
  return `${mins}:${String(secs).padStart(2, '0')}`
}

export function formatDateYmd(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  // 按东八区（Asia/Shanghai）展示上传日期
  const cst = new Date(d.getTime() + 8 * 60 * 60 * 1000)
  const y = cst.getUTCFullYear()
  const m = String(cst.getUTCMonth() + 1).padStart(2, '0')
  const day = String(cst.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

const RAW_TIMESTAMP_LINE =
  /^\s*[[(]?\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:\s*(?:Z|[+-]\d{2}:?\d{2}|UTC|GMT))?|\s+\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?\s*(?:Z|[+-]\d{2}:?\d{2}|UTC|GMT))[\])]?\s*$/i
const LEADING_ISO_TIMESTAMP =
  /^\s*[[(]?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})[\])]?(?:\s*[-–—|:]\s*|\s+)/i

/** 将 Derpibooru 简介（Markdown / Textile / BBCode）清理为简洁纯文本 */
export function cleanDescription(markup: string | null | undefined, max = 140): string {
  if (!markup) return ''
  const source = markup.replace(/\r\n?/g, '\n').replace(/```[\s\S]*?(?:```|$)/g, '\n')
  for (const paragraph of source.split(/\n\s*\n/)) {
    let seenProse = false
    const cleaned = decodeHtmlEntities(
      paragraph
        .split('\n')
        .map((line) => {
          let s = line
            .replace(/^\s{0,3}#{1,6}\s+/, '')
            .replace(/^\s*(?:>\s?)+/, '')
            .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
            .replace(/^\s*(?:[-*_]\s*){3,}$/, '')
            .replace(/^\s*(?:bq|h[1-6]|p)\.\s+/i, '')
            .replace(/\|\|[\s\S]*?\|\|/g, '')
            .replace(/\[spoiler\][\s\S]*?\[\/spoiler\]/gi, '')
            .replace(/\[img[^\]]*\][\s\S]*?\[\/img\]/gi, '')
            .replace(/\[url=[^\]]*\]([\s\S]*?)\[\/url\]/gi, '$1')
            .replace(/\[\/?(?:b|i|u|s|url|quote|code|list|\*|color|size|font|center|left|right|align|div|p|span|h[1-6]|br|hr|sup|sub)(?:=[^\]]*)?\]/gi, '')
            .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
            .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
            .replace(/"([^"]+)":\S+/g, '$1')
            .replace(/!\S+?\.(?:png|jpe?g|gif|webp|svg)!/gi, '')
            .replace(/`([^`]*)`/g, '$1')
            .replace(/(\*\*|__|~~|==)(?=\S)([\s\S]*?\S)\1/g, '$2')
            .replace(/<[^>]+>/g, '')
          if (!seenProse) {
            if (RAW_TIMESTAMP_LINE.test(s)) s = ''
            else s = s.replace(LEADING_ISO_TIMESTAMP, '')
            if (s.trim()) seenProse = true
          }
          return s
        })
        .join(' '),
    )
      .replace(/\s+/g, ' ')
      .trim()

    if (!cleaned) continue
    const chars = Array.from(cleaned)
    return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : cleaned
  }
  return ''
}
