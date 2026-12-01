export type ShareRenderMode = 'text' | 'card'

export interface Config {
  baseUrl: string
  token: string
  cookie: string
  scheduleEnabled: boolean
  scheduleHour: number
  scheduleMinute: number
  scheduleTargetGroup: string
  announceEnabled: boolean
  announceInterval: number
  announceTargetGroup: string
  shareParseEnabled: boolean
  shareApiBase: string
  shareRelayUrl: string
  shareRenderMode: ShareRenderMode
  shareTargetGroups: string[]
  shareBlockedTags: string[]
  shareMaxTags: number
}

export interface ShareLinkInfo {
  share_id: string
  url: string
  share_type: string
  image_id: number | null
  target_url: string
  target_path: string
  title: string
  description: string
  preview_status: string
  preview_image_url: string | null
  created_at?: string
  expires_at?: string | null
}

export interface DerpiRepresentations {
  full?: string
  large?: string
  medium?: string
  small?: string
  tall?: string
  thumb?: string
  thumb_small?: string
  thumb_tiny?: string
}

export interface DerpiImageInfo {
  id: number
  width: number
  height: number
  format?: string
  mime_type?: string
  size?: number
  score: number
  upvotes: number
  downvotes: number
  faves?: number
  comment_count: number
  uploader: string | null
  uploader_id?: number | null
  created_at?: string
  tags: string[]
  description?: string
  source_url?: string | null
  source_urls?: string[]
  view_url?: string
  animated?: boolean
  duration?: number | null
  representations?: DerpiRepresentations
}

export interface TagTranslationsResult {
  translations: Record<string, string>
  categories: Record<string, string>
}

export interface DownloadedImage {
  buffer: Buffer
  mime: string
  url: string
}

export interface ShareCardData {
  imageId: number
  targetUrl: string
  imageDataUri: string | null
  mediaBadge: string | null
  blockedReason: string | null
  ratings: { tag: string; label: string; tone: string }[]
  artists: string[]
  ocs: string[]
  characters: string[]
  tags: string[]
  extraTagCount: number
  score?: number
  upvotes?: number
  downvotes?: number
  faves?: number
  commentCount?: number
  specs: string
  uploaderLine: string
  description: string
  sourceUrl: string | null
}

export interface GetUserResponse {
  success: boolean
  user?: UserInfo
  error?: string
}

export interface DevPasswordResponse {
  success: boolean
  password?: string
  error?: string
}

export interface AnnouncementResponse {
  success: boolean
  announcement?: Announcement
  error?: string
}

export interface Announcement {
  version: string
  title: string
  content: string
  date: string
}

export interface DictionaryResponse {
  stats: {
    total: number
    translated: number
    leaderboard: LeaderboardEntry[]
  }
}

export interface LeaderboardEntry {
  username: string
  count: number
}

export interface UserInfo {
  id: number
  username: string
  email: string
  avatar: string
  banner: string
  role: string
  bio: string
  gender: string
  birthday: string
  race: string
  api_key: string
  derpi_user_id: string
  derpi_username: string
  settings: string
  experience: number
  coins: number
  equipped_badges: string
  is_developer: boolean
  api_accel_banned: number
  level: number
  badge_expires: Record<string, string | null>
}
