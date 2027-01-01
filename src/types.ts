export type ShareRenderMode = 'text' | 'card'

export interface Config {
  baseUrl: string
  token?: string
  authBind?: string
  csrfToken?: string
  scheduleEnabled: boolean
  scheduleHour: number
  scheduleMinute: number
  scheduleTargetGroup: string
  announceEnabled: boolean
  announceInterval: number
  announceTargetGroup: string
  shareParseEnabled: boolean
  shareRelayUrl: string
  shareRenderMode: ShareRenderMode
  shareTargetGroups: string[]
  shareBlockedTags: string[]
  shareMaxTags: number
}

export interface ShareLinkInfo {
  share_id: string
  url: string
  share_type: 'image' | 'generic'
  image_id: number | null
  target_url: string
  target_path: string
  title: string
  description: string
  preview_status: 'generic' | 'cached' | 'blocked' | 'unavailable' | 'expired'
  preview_image_url: string | null
  created_at: string
  expires_at: string | null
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
  safety?: string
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
  cache_policy?: { hit_seconds: number; miss_seconds: number; revision: number }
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

export interface Announcement {
  id: number
  version: string
  title: string
  content: string
  created_at: string
}

export interface DictionaryStats {
  total: number
  translated: number
  ten_plus: { total: number; translated: number }
  leaderboard: LeaderboardEntry[]
}

export interface LeaderboardEntry {
  user_id: number
  username: string
  count: number
}

export interface UserInfo {
  id: number
  username: string
  email: string | null
  email_verified: boolean
  role: string
  coins: number
  experience: number
  avatar: string | null
  banner: string | null
  bio: string
  gender: string
  race: string
  birthday: string | null
  created_at: string
  profile_revision: number
  settings: Record<string, unknown>
  settings_revision: number
  upstream_credential_status: 'unbound' | 'no_activity' | 'key_verified' | 'verified' | 'invalid'
  upstream_credential_revision: number
  upstream_binding_revision: number
  upstream_identity: { id: number; name: string } | null
  equipped_badges: {
    id: number
    name: string
    color: string
    expires_at: string | null
    position: number
  }[]
  developer_access: {
    user_id: number
    revision: number
    enabled: boolean
    active: boolean
    banned: boolean
    source: string | null
    grant_generation: number | null
    maintenance_generation: number
    maintenance_expires_at: string | null
    inactive_reason: string | null
    attempts: number
    locked_until: string | null
    retry_after: number
    prerequisites: { api_bound: boolean; level_gt_3: boolean; current_level: number }
  }
}
