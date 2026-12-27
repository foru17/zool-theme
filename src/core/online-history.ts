import type { OnlineDay, OnlineHistory, OnlinePeriod } from './model'

/** The slice of one panel-local day that lies inside the query window. */
export interface DayWindow {
  dayStart: number
  dayEnd: number
  /** Intersection of this day with the query window. */
  start: number
  end: number
  seconds: number
  leftPct: number
  rightPct: number
}

/** One stretch of online time, clipped to a day, positioned on a 00:00–24:00 axis. */
export interface OnlineSegment {
  start: number
  end: number
  seconds: number
  leftPct: number
  widthPct: number
  ongoing: boolean
}

export interface OnlineDayRow extends OnlineDay {
  window: DayWindow
  segments: OnlineSegment[]
}

export interface OnlinePeriodGroup {
  date: string
  total: number
  segments: OnlineSegment[]
}

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(timeZone?: string): Intl.DateTimeFormat {
  const key = timeZone ?? ''
  const cached = formatters.get(key)
  if (cached) return cached

  const make = (zone?: string) =>
    new Intl.DateTimeFormat('en-GB', {
      ...(zone ? { timeZone: zone } : {}),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })

  let f: Intl.DateTimeFormat
  try {
    f = make(timeZone)
  } catch {
    // An invalid time zone name should not take the whole page down.
    f = make()
  }
  formatters.set(key, f)
  return f
}

function zonedParts(ms: number, timeZone?: string) {
  const values: Record<string, number> = {}
  for (const part of formatter(timeZone).formatToParts(new Date(ms))) {
    if (part.type !== 'literal') values[part.type] = Number(part.value)
  }
  return {
    year: values.year,
    month: values.month,
    day: values.day,
    hour: values.hour,
    minute: values.minute,
    second: values.second,
  }
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/** `YYYY-MM-DD` in the panel's time zone. */
export function zonedDate(ms: number, timeZone?: string): string {
  const p = zonedParts(ms, timeZone)
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`
}

/** `HH:mm`, or `HH:mm:ss` with `withSeconds`, in the panel's time zone. */
export function zonedClock(ms: number, timeZone?: string, withSeconds = false): string {
  const p = zonedParts(ms, timeZone)
  return `${pad2(p.hour)}:${pad2(p.minute)}${withSeconds ? `:${pad2(p.second)}` : ''}`
}

/** The calendar date after `date` (`YYYY-MM-DD`). */
export function nextDate(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10)
}

function offsetAt(ms: number, timeZone: string): number {
  const p = zonedParts(ms, timeZone)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000
}

/** Epoch ms of the first instant of a panel-local calendar date. */
export function zonedDayStart(date: string, timeZone?: string): number {
  const [year, month, day] = date.split('-').map(Number)
  if (!timeZone) return new Date(year, month - 1, day).getTime()
  const utcMidnight = Date.UTC(year, month - 1, day)
  let start = utcMidnight - offsetAt(utcMidnight, timeZone)
  const p = zonedParts(start, timeZone)
  if (p.hour !== 0 || p.minute !== 0 || p.second !== 0) start = utcMidnight - offsetAt(start, timeZone)
  return start
}

function wallPercent(ms: number, timeZone?: string): number {
  const p = zonedParts(ms, timeZone)
  return ((p.hour * 3600 + p.minute * 60 + p.second) / 86_400) * 100
}

function positionInDay(at: number, dayStart: number, dayEnd: number, timeZone?: string): number {
  if (at <= dayStart) return 0
  if (at >= dayEnd) return 100
  return wallPercent(at, timeZone)
}

export function buildDayWindow(date: string, windowStart: number, windowEnd: number, timeZone?: string): DayWindow {
  const dayStart = zonedDayStart(date, timeZone)
  const dayEnd = zonedDayStart(nextDate(date), timeZone)
  const start = Math.max(dayStart, windowStart)
  const end = Math.min(dayEnd, windowEnd)
  return {
    dayStart,
    dayEnd,
    start,
    end,
    seconds: Math.max(0, Math.round((end - start) / 1000)),
    leftPct: positionInDay(start, dayStart, dayEnd, timeZone),
    rightPct: positionInDay(end, dayStart, dayEnd, timeZone),
  }
}

export function buildOnlineSegments(
  periods: readonly OnlinePeriod[],
  window: DayWindow,
  timeZone?: string,
): OnlineSegment[] {
  const out: OnlineSegment[] = []
  for (const period of periods) {
    const start = Math.max(period.start, window.start)
    const end = Math.min(period.end, window.end)
    if (end <= start) continue
    const leftPct = positionInDay(start, window.dayStart, window.dayEnd, timeZone)
    const rightPct = positionInDay(end, window.dayStart, window.dayEnd, timeZone)
    out.push({
      start,
      end,
      seconds: Math.round((end - start) / 1000),
      leftPct,
      widthPct: Math.max(0, rightPct - leftPct),
      ongoing: period.ongoing && end === period.end,
    })
  }
  return out.sort((a, b) => a.start - b.start)
}

export function buildOnlineDayRows(history: OnlineHistory): OnlineDayRow[] {
  const timeZone = history.timezone || undefined
  return [...history.daily]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((day) => {
      const window = buildDayWindow(day.date, history.windowStart, history.windowEnd, timeZone)
      return { ...day, window, segments: buildOnlineSegments(history.periods, window, timeZone) }
    })
}

export function buildOnlineGroups(rows: readonly OnlineDayRow[]): OnlinePeriodGroup[] {
  return rows
    .filter((row) => row.segments.length > 0)
    .map((row) => ({
      date: row.date,
      total: row.segments.reduce((sum, segment) => sum + segment.seconds, 0),
      segments: row.segments,
    }))
    .sort((a, b) => b.date.localeCompare(a.date))
}

export function mergePeriods(periods: readonly OnlinePeriod[]): OnlinePeriod[] {
  const sorted = [...periods].sort((a, b) => a.start - b.start)
  const merged: OnlinePeriod[] = []
  for (const period of sorted) {
    const last = merged[merged.length - 1]
    if (last && period.start < last.end) {
      last.end = Math.max(last.end, period.end)
      last.ongoing = last.ongoing || period.ongoing
    } else {
      merged.push({ ...period })
    }
  }
  return merged
}

/** The complement of the online periods inside the window, day by day. */
export function buildOfflineGroups(history: OnlineHistory): OnlinePeriodGroup[] {
  const timeZone = history.timezone || undefined
  const merged = mergePeriods(history.periods)
  const groups: OnlinePeriodGroup[] = []

  for (const row of buildOnlineDayRows(history)) {
    const { dayStart, dayEnd, start, end } = row.window
    if (end <= start) continue
    const segments: OnlineSegment[] = []
    const push = (from: number, to: number) => {
      if (to <= from) return
      const leftPct = positionInDay(from, dayStart, dayEnd, timeZone)
      const rightPct = positionInDay(to, dayStart, dayEnd, timeZone)
      segments.push({
        start: from,
        end: to,
        seconds: Math.round((to - from) / 1000),
        leftPct,
        widthPct: Math.max(0, rightPct - leftPct),
        ongoing: false,
      })
    }
    let cursor = start
    for (const period of merged) {
      if (period.end <= start) continue
      if (period.start >= end) break
      const periodStart = Math.max(period.start, start)
      if (periodStart > cursor) push(cursor, periodStart)
      cursor = Math.max(cursor, Math.min(period.end, end))
    }
    if (cursor < end) push(cursor, end)
    if (segments.length) groups.push({ date: row.date, total: segments.reduce((sum, s) => sum + s.seconds, 0), segments })
  }

  groups.sort((a, b) => b.date.localeCompare(a.date))
  if (!history.currentlyOnline && groups.length) {
    const newest = groups[0].segments
    const last = newest[newest.length - 1]
    if (last && last.end === history.windowEnd) last.ongoing = true
  }
  return groups
}
