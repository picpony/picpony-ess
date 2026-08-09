import { Session } from 'koishi'

export function parseBadges(raw: string): { name: string; color: string }[] {
  try {
    return JSON.parse(raw) || []
  } catch {
    return []
  }
}

export function isGroupAdmin(session?: Session): boolean {
  const role = (session?.event as any)?.sender?.role || ''
  return role === 'owner' || role === 'admin'
}
