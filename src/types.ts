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
