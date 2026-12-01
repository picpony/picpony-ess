import { Context, h, Logger, Session } from 'koishi'
import type {
  Config,
  DerpiImageInfo,
  DownloadedImage,
  ShareCardData,
  ShareLinkInfo,
} from './types'
import { PicponyService } from './service'
import {
  cleanDescription,
  extractImageIdFromPath,
  formatBytes,
  formatDateYmd,
  formatDuration,
  normalizeDerpiUrl,
  rewriteDerpiWebmThumbToGif,
  tagTranslationKey,
} from './utils'

const logger = new Logger('picpony-ess')

const MAX_LINKS_PER_MESSAGE = 3
const SEEN_MESSAGE_LIMIT = 200
const MAX_ARTISTS_DISPLAY = 6
const MAX_OCS_DISPLAY = 6
const MAX_CHARACTERS_DISPLAY = 6

const IMAGE_WORKER_BASE = 'https://147052.xyz/?url='
const IMAGE_CDN_BASE = 'https://wsrv.nl/?url='

/**
 * 匹配形如 https://picpony.top/s/xxx 或 https://sub.picpony.top/s/xxx 的分享链接。
 * 后端 share_links.rs::valid_token 规定 share_id 为 16-64 位 base64url 字符。
 */
const SHARE_LINK_RE =
  /https?:\/\/((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*picpony\.top)\/s\/([A-Za-z0-9_-]{16,64})(?![A-Za-z0-9_-]|\/[A-Za-z0-9._~%-])/gi

const RATING_META: Record<string, { label: string; rank: number; tone: string }> = {
  safe: { label: '安全', rank: 0, tone: 'green' },
  suggestive: { label: '暗示', rank: 1, tone: 'yellow' },
  questionable: { label: '存疑', rank: 2, tone: 'orange' },
  explicit: { label: '限制级', rank: 3, tone: 'red' },
  'semi-grimdark': { label: '轻度暗黑', rank: 4, tone: 'indigo' },
  grimdark: { label: '暗黑', rank: 5, tone: 'purple' },
  grotesque: { label: '猎奇', rank: 6, tone: 'red' },
}

const KNOWN_CHARACTERS = new Set([
  'twilight sparkle',
  'pinkie pie',
  'fluttershy',
  'rarity',
  'applejack',
  'rainbow dash',
  'spike',
  'princess celestia',
  'princess luna',
  'princess cadance',
  'starlight glimmer',
  'sunset shimmer',
  'trixie',
  'derpy hooves',
  'apple bloom',
  'scootaloo',
  'sweetie belle',
  'discord',
  'queen chrysalis',
  'lyra heartstrings',
  'bon bon',
  'vinyl scratch',
  'octavia melody',
  'big macintosh',
  'maud pie',
  'sunburst',
  'nightmare moon',
  'tempest shadow',
  'cozy glow',
  'shining armor',
  'flurry heart',
  'gilda',
  'zecora',
  'coco pommel',
  'minuette',
  'moondancer',
  'sci-twi',
  'izzy moonbow',
  'sunny starscout',
  'pipp petals',
  'zipp storm',
  'hitch trailblazer',
  'misty brightdawn',
  'sprout cloverleaf',
  'opaline arcana',
])

const LOW_SIGNAL_TAGS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webm',
  'svg',
  'high res',
  'absurd res',
  'artist needed',
  'source needed',
  'useless source url',
  'derpibooru exclusive',
])

export interface MatchedShareLink {
  rawUrl: string
  host: string
  shareId: string
}

export function extractShareLinksFromText(text: string): MatchedShareLink[] {
  if (!text) return []
  const results: MatchedShareLink[] = []
  const seen = new Set<string>()

  SHARE_LINK_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = SHARE_LINK_RE.exec(text)) !== null) {
    const rawUrl = match[0]
    const host = match[1].toLowerCase()
    const shareId = match[2]
    if (seen.has(shareId)) continue
    seen.add(shareId)
    results.push({ rawUrl, host, shareId })
    if (results.length >= MAX_LINKS_PER_MESSAGE) break
  }
  return results
}

function collectTextFromElements(elements: any[], out: string[]) {
  for (const el of elements) {
    if (!el || typeof el !== 'object') continue
    // 忽略引用回复消息中的链接，避免回复他人消息时重复触发解析
    if (el.type === 'quote') continue
    const attrs = el.attrs || {}
    if (el.type === 'text' && typeof attrs.content === 'string') {
      out.push(attrs.content)
    }
    if (el.type === 'a' && typeof attrs.href === 'string') {
      out.push(attrs.href)
    }
    if (Array.isArray(el.children) && el.children.length > 0) {
      collectTextFromElements(el.children, out)
    }
  }
}

export function extractShareLinks(session: Session): MatchedShareLink[] {
  const chunks: string[] = []
  if (Array.isArray(session.elements) && session.elements.length > 0) {
    collectTextFromElements(session.elements, chunks)
  } else if (typeof session.content === 'string' && session.content) {
    const stripped = session.content
      .replace(/<quote\b[^>]*>[\s\S]*?<\/quote>/gi, '')
      .replace(/<quote\b[^>]*\/>/gi, '')
    chunks.push(stripped)
  }
  if (chunks.length === 0) return []
  return extractShareLinksFromText(chunks.join('\n'))
}

function isAllowedSession(session: Session, config: Config): boolean {
  const allowed = (config.shareTargetGroups || [])
    .map((id) => String(id).trim())
    .filter(Boolean)
  if (allowed.length === 0) return true
  const channelId = session.channelId ? String(session.channelId) : ''
  const guildId = session.guildId ? String(session.guildId) : ''
  return allowed.includes(channelId) || (!!guildId && allowed.includes(guildId))
}

function detectMediaType(image: DerpiImageInfo | null): { format: string; isVideo: boolean; isGif: boolean } {
  if (!image) return { format: '', isVideo: false, isGif: false }
  const fullUrl = image.representations?.full || image.view_url || ''
  const urlExt = fullUrl.split(/[?#]/, 1)[0].split('.').pop()?.toLowerCase() || ''
  const format = (image.format || urlExt || '').toLowerCase()
  const isVideo = format === 'webm' || format === 'mp4'
  const isGif = !isVideo && (format === 'gif' || image.animated === true)
  return { format, isVideo, isGif }
}

function isRasterOrGifUrl(url: string): boolean {
  const clean = url.split(/[?#]/, 1)[0].toLowerCase()
  return !clean.endsWith('.webm') && !clean.endsWith('.mp4') && !clean.endsWith('.svg')
}

function expandDerpiUrl(rawUrl: string, allowWsrv: boolean): string[] {
  const encoded = encodeURIComponent(rawUrl)
  if (allowWsrv) {
    return [`${IMAGE_WORKER_BASE}${encoded}`, `${IMAGE_CDN_BASE}${encoded}`, rawUrl]
  }
  return [`${IMAGE_WORKER_BASE}${encoded}`, rawUrl]
}

export function buildImageDownloadCandidates(
  link: ShareLinkInfo,
  image: DerpiImageInfo | null,
  shareApiBase: string,
): { urls: string[]; format: string; isVideo: boolean; isGif: boolean } {
  const { format, isVideo, isGif } = detectMediaType(image)
  const previewCandidates: string[] = []
  if (link.preview_image_url) {
    previewCandidates.push(link.preview_image_url)
    previewCandidates.push(`${shareApiBase}/share-links/${encodeURIComponent(link.share_id)}/preview-image`)
  }

  const urls: string[] = []
  const reps = image?.representations

  if (isVideo) {
    // 视频优先使用后端已缓存的 GIF 缩略图，其次按 Derpicdn 规则派生 thumb*.gif
    urls.push(...previewCandidates)
    for (const raw of [reps?.thumb, reps?.thumb_small, reps?.thumb_tiny]) {
      const gifUrl = rewriteDerpiWebmThumbToGif(raw)
      if (gifUrl) urls.push(...expandDerpiUrl(gifUrl, false))
    }
  } else if (isGif) {
    // 动图跳过 wsrv.nl（默认会抽帧成静态图），优先中等尺寸兼顾清晰度与体积
    for (const raw of [reps?.medium, reps?.small, reps?.thumb, reps?.large, reps?.full]) {
      const normalized = normalizeDerpiUrl(raw)
      if (normalized && isRasterOrGifUrl(normalized)) {
        urls.push(...expandDerpiUrl(normalized, false))
      }
    }
    urls.push(...previewCandidates)
  } else if (image) {
    for (const raw of [reps?.large, reps?.medium, reps?.small, reps?.thumb, reps?.full, image.view_url]) {
      const normalized = normalizeDerpiUrl(raw)
      if (normalized && isRasterOrGifUrl(normalized)) {
        urls.push(...expandDerpiUrl(normalized, true))
      }
    }
    urls.push(...previewCandidates)
  } else {
    urls.push(...previewCandidates)
  }

  return { urls: [...new Set(urls)], format, isVideo, isGif }
}

function pickSourceUrl(image: DerpiImageInfo | null): string | null {
  if (!image) return null
  const list = [
    ...(image.source_url ? [image.source_url] : []),
    ...(Array.isArray(image.source_urls) ? image.source_urls : []),
  ]
  for (const raw of list) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (/^https?:\/\//i.test(trimmed)) return trimmed
  }
  return null
}

function classifyTags(
  rawTags: string[],
  translations: Record<string, string>,
  categories: Record<string, string>,
  maxTags: number,
) {
  const ratings: { tag: string; label: string; rank: number; tone: string }[] = []
  const artists: string[] = []
  const ocs: string[] = []
  const characters: string[] = []
  const regular: string[] = []

  const seenArtists = new Set<string>()
  const seenOcs = new Set<string>()
  const seenChars = new Set<string>()
  const seenRegular = new Set<string>()

  const translate = (tag: string, fallback: string) => {
    const cn = translations[tagTranslationKey(tag)]
    return typeof cn === 'string' && cn.trim() ? cn.trim() : fallback
  }

  for (const raw of rawTags) {
    if (typeof raw !== 'string') continue
    const tag = raw.trim()
    if (!tag) continue
    const lower = tag.toLowerCase()

    if (lower.startsWith('spoiler:') || lower.startsWith('suggestion:')) continue

    const ratingInfo = RATING_META[lower]
    if (ratingInfo) {
      if (!ratings.some((r) => r.tag === lower)) {
        ratings.push({ tag: lower, label: ratingInfo.label, rank: ratingInfo.rank, tone: ratingInfo.tone })
      }
      continue
    }

    if (lower.startsWith('artist:')) {
      const name = tag.slice(7).trim()
      if (name && !seenArtists.has(name.toLowerCase())) {
        seenArtists.add(name.toLowerCase())
        artists.push(name)
      }
      continue
    }

    if (lower.startsWith('oc:')) {
      const name = tag.slice(3).trim()
      if (name && !seenOcs.has(name.toLowerCase())) {
        seenOcs.add(name.toLowerCase())
        ocs.push(translate(tag, name))
      }
      continue
    }

    const key = tagTranslationKey(tag)
    const isChar =
      lower.startsWith('character:') ||
      categories[key] === 'character' ||
      KNOWN_CHARACTERS.has(lower)

    if (isChar) {
      const fallback = lower.startsWith('character:') ? tag.slice(10).trim() : tag
      const label = translate(tag, fallback)
      if (label && !seenChars.has(label.toLowerCase())) {
        seenChars.add(label.toLowerCase())
        characters.push(label)
      }
      continue
    }

    if (LOW_SIGNAL_TAGS.has(lower)) continue
    const label = translate(tag, tag)
    if (label && !seenRegular.has(label.toLowerCase())) {
      seenRegular.add(label.toLowerCase())
      regular.push(label)
    }
  }

  ratings.sort((a, b) => a.rank - b.rank)

  const visibleTags = maxTags > 0 ? regular.slice(0, maxTags) : []
  const extraTagCount = maxTags > 0 ? Math.max(0, regular.length - maxTags) : 0

  return {
    ratings: ratings.map(({ tag, label, tone }) => ({ tag, label, tone })),
    artists: artists.slice(0, MAX_ARTISTS_DISPLAY),
    extraArtists: Math.max(0, artists.length - MAX_ARTISTS_DISPLAY),
    ocs: ocs.slice(0, MAX_OCS_DISPLAY),
    extraOcs: Math.max(0, ocs.length - MAX_OCS_DISPLAY),
    characters: characters.slice(0, MAX_CHARACTERS_DISPLAY),
    extraCharacters: Math.max(0, characters.length - MAX_CHARACTERS_DISPLAY),
    tags: visibleTags,
    extraTagCount,
  }
}

export function buildShareViewModel(params: {
  link: ShareLinkInfo
  imageId: number
  image: DerpiImageInfo | null
  translations: Record<string, string>
  categories: Record<string, string>
  downloadedImage: DownloadedImage | null
  blockedReason: string | null
  format: string
  isVideo: boolean
  isGif: boolean
  maxTags: number
}): { text: string; card: ShareCardData } {
  const {
    link,
    imageId,
    image,
    translations,
    categories,
    downloadedImage,
    blockedReason,
    format,
    isVideo,
    isGif,
    maxTags,
  } = params

  const targetUrl = link.target_url || `https://picpony.top/pic/${imageId}`
  const grouped = classifyTags(image?.tags || [], translations, categories, maxTags)

  const durationText = isVideo && image?.duration ? formatDuration(image.duration) : ''
  const mediaBadge = isVideo
    ? durationText
      ? `视频 ${durationText}`
      : '视频'
    : isGif
      ? '动图 GIF'
      : null

  const specParts: string[] = []
  if (image && image.width > 0 && image.height > 0) {
    specParts.push(`${image.width}×${image.height}`)
  }
  if (image?.size && image.size > 0) {
    specParts.push(formatBytes(image.size))
  }
  if (format) {
    const upper = format.toUpperCase()
    if (isVideo) specParts.push(durationText ? `${upper} (视频 ${durationText})` : `${upper} (视频)`)
    else if (isGif) specParts.push(`${upper} (动图)`)
    else specParts.push(upper)
  }
  const specs = specParts.join(' · ')

  let uploaderLine = ''
  if (image) {
    const uploader = image.uploader && image.uploader.trim() ? image.uploader.trim() : '匿名用户'
    const dateStr = formatDateYmd(image.created_at)
    uploaderLine = dateStr ? `上传：${uploader} · ${dateStr}` : `上传：${uploader}`
  }

  const description = cleanDescription(image?.description, 120)
  const sourceUrl = pickSourceUrl(image)

  // 组装纯文本消息
  const ratingText = grouped.ratings.map((r) => `[${r.label}]`).join('')
  const mediaTag = mediaBadge ? ` [${mediaBadge}]` : ''
  const header = `PicPony #${imageId}${ratingText ? ` ${ratingText}` : ''}${mediaTag}`

  const lines: string[] = [header]

  if (blockedReason) {
    lines.push(`提示：${blockedReason}`)
  }

  if (grouped.artists.length > 0) {
    const suffix = grouped.extraArtists > 0 ? ` 等 ${grouped.artists.length + grouped.extraArtists} 位` : ''
    lines.push(`画师：${grouped.artists.join('、')}${suffix}`)
  }
  if (grouped.ocs.length > 0) {
    const suffix = grouped.extraOcs > 0 ? ` (+${grouped.extraOcs})` : ''
    lines.push(`OC：${grouped.ocs.join('、')}${suffix}`)
  }
  if (grouped.characters.length > 0) {
    const suffix = grouped.extraCharacters > 0 ? ` (+${grouped.extraCharacters})` : ''
    lines.push(`角色：${grouped.characters.join('、')}${suffix}`)
  }
  if (grouped.tags.length > 0) {
    const suffix = grouped.extraTagCount > 0 ? ` (+${grouped.extraTagCount})` : ''
    lines.push(`标签：${grouped.tags.join('、')}${suffix}`)
  }

  if (image && typeof image.score === 'number') {
    const statsParts = [`评分 ${image.score} (▲${image.upvotes} ▼${image.downvotes})`]
    if (typeof image.faves === 'number') statsParts.push(`收藏 ${image.faves}`)
    if (image.comment_count > 0) statsParts.push(`评论 ${image.comment_count}`)
    lines.push(`数据：${statsParts.join(' · ')}`)
  }

  if (specs) lines.push(`规格：${specs}`)
  if (uploaderLine) lines.push(uploaderLine)
  if (description) lines.push(`简介：${description}`)
  if (sourceUrl) lines.push(`来源：${sourceUrl}`)

  if (isVideo) {
    lines.push(`观看完整视频：${targetUrl}`)
  } else if (blockedReason || !image) {
    lines.push(`查看链接：${targetUrl}`)
  }

  const imageDataUri = downloadedImage
    ? `data:${downloadedImage.mime};base64,${downloadedImage.buffer.toString('base64')}`
    : null

  const card: ShareCardData = {
    imageId,
    targetUrl,
    imageDataUri,
    mediaBadge,
    blockedReason,
    ratings: grouped.ratings,
    artists: grouped.artists,
    ocs: grouped.ocs,
    characters: grouped.characters,
    tags: grouped.tags,
    extraTagCount: grouped.extraTagCount,
    score: image?.score,
    upvotes: image?.upvotes,
    downvotes: image?.downvotes,
    faves: image?.faves,
    commentCount: image?.comment_count,
    specs,
    uploaderLine,
    description,
    sourceUrl,
  }

  return { text: lines.join('\n'), card }
}

async function processOneShareLink(
  session: Session,
  service: PicponyService,
  config: Config,
  matched: MatchedShareLink,
) {
  const link = await service.resolveShareLink(matched.shareId, matched.host)
  if (!link) {
    logger.debug(`分享链接未找到或无法解析: ${matched.rawUrl}`)
    return
  }

  const imageId =
    typeof link.image_id === 'number' && Number.isSafeInteger(link.image_id) && link.image_id > 0
      ? link.image_id
      : extractImageIdFromPath(link.target_path)

  // 非图片分享链接（如收藏夹/帖子/搜索页）静默跳过
  if (!imageId) {
    logger.debug(`非图片分享链接，已跳过: ${matched.rawUrl} (type=${link.share_type})`)
    return
  }

  // 严格遵循后端预览安全策略：被全局屏蔽、限制级(explicit)或私密收藏的图片不拉取也不发送外部预览
  if (link.preview_status === 'blocked') {
    const blockedReason = link.description || '此内容不提供外部缩略图预览，请在 PicPony 内查看。'
    const { text, card } = buildShareViewModel({
      link,
      imageId,
      image: null,
      translations: {},
      categories: {},
      downloadedImage: null,
      blockedReason,
      format: '',
      isVideo: false,
      isGif: false,
      maxTags: config.shareMaxTags ?? 10,
    })
    await sendShareResult(session, service, config, text, card, null)
    return
  }

  const image = await service.getDerpiImage(imageId, matched.host)

  // 检查配置的敏感/过滤标签（防误发 NSFW/违规图）
  const blockedTagSet = new Set(
    (config.shareBlockedTags || []).map((t) => t.trim().toLowerCase()).filter(Boolean),
  )
  const hitBlockedTags: string[] = []
  if (image?.tags && blockedTagSet.size > 0) {
    for (const rawTag of image.tags) {
      const lower = rawTag.trim().toLowerCase()
      if (blockedTagSet.has(lower) && !hitBlockedTags.includes(lower)) {
        hitBlockedTags.push(lower)
      }
    }
  }

  const blockedReason =
    hitBlockedTags.length > 0
      ? `包含已过滤标签（${hitBlockedTags.map((t) => RATING_META[t]?.label || t).join('、')}），已隐藏图片预览`
      : null

  const { urls: imageCandidates, format, isVideo, isGif } = buildImageDownloadCandidates(
    link,
    image,
    service.shareApiBase,
  )

  // 并行拉取标签中文翻译与图片字节，缩短响应延迟
  const [translationRes, downloadedImage] = await Promise.all([
    image?.tags?.length ? service.getTagTranslations(image.tags, matched.host) : Promise.resolve({ translations: {}, categories: {} }),
    blockedReason ? Promise.resolve(null) : service.downloadImageBuffer(imageCandidates),
  ])

  const { text, card } = buildShareViewModel({
    link,
    imageId,
    image,
    translations: translationRes.translations,
    categories: translationRes.categories,
    downloadedImage,
    blockedReason,
    format,
    isVideo,
    isGif,
    maxTags: config.shareMaxTags ?? 10,
  })

  await sendShareResult(session, service, config, text, card, downloadedImage)
}

async function sendShareResult(
  session: Session,
  service: PicponyService,
  config: Config,
  text: string,
  card: ShareCardData,
  downloadedImage: DownloadedImage | null,
) {
  if (config.shareRenderMode === 'card' && service.puppeteer) {
    try {
      const base64 = await service.renderShareCard(card)
      if (base64) {
        await session.send(h.image(`data:image/png;base64,${base64}`))
        return
      }
    } catch (err: any) {
      logger.warn('分享卡片渲染失败，降级为图文模式:', err?.message || err)
    }
  }

  if (downloadedImage) {
    const dataUri = `data:${downloadedImage.mime};base64,${downloadedImage.buffer.toString('base64')}`
    await session.send([h.image(dataUri), h.text(`\n${text}`)])
  } else {
    await session.send(text)
  }
}

export function registerShareParser(ctx: Context, service: PicponyService, config: Config) {
  const seenMessages = new Set<string>()

  ctx.middleware((session, next) => {
    if (session.userId && session.selfId && session.userId === session.selfId) {
      return next()
    }
    if (!isAllowedSession(session, config)) {
      return next()
    }

    const links = extractShareLinks(session)
    if (links.length === 0) {
      return next()
    }

    if (session.messageId) {
      const msgKey = `${session.platform || ''}:${session.channelId || ''}:${session.messageId}`
      if (seenMessages.has(msgKey)) return next()
      seenMessages.add(msgKey)
      if (seenMessages.size > SEEN_MESSAGE_LIMIT) {
        const oldest = seenMessages.values().next().value
        if (oldest) seenMessages.delete(oldest)
      }
    }

    void (async () => {
      for (const link of links) {
        try {
          await processOneShareLink(session, service, config, link)
        } catch (err: any) {
          logger.error(`解析分享链接失败 (${link.rawUrl}):`, err)
        }
      }
    })()

    return next()
  })

  logger.info(`分享链接自动解析已启用（模式: ${config.shareRenderMode || 'text'}）`)
}
