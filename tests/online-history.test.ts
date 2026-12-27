import { afterEach, describe, expect, it, vi } from 'vitest'
import { mapOnlineHistory, nezha, type NezhaOnlineHistory } from '../src/adapters/nezha'
import {
  buildDayWindow,
  buildOfflineGroups,
  buildOnlineDayRows,
  buildOnlineGroups,
  mergePeriods,
  zonedClock,
  zonedDate,
  zonedDayStart,
} from '../src/core/online-history'
import type { OnlineHistory } from '../src/core/model'

const HOUR = 3_600_000
const DAY = 24 * HOUR

afterEach(() => {
  vi.unstubAllGlobals()
})

function history(over: Partial<OnlineHistory> = {}): OnlineHistory {
  const start = Date.parse('2026-12-26T00:00:00Z')
  return {
    days: 1,
    maxDays: 30,
    timezone: 'UTC',
    tzOffset: 0,
    windowStart: start,
    windowEnd: start + DAY,
    totalOnlineSeconds: 0,
    onlineRate: 0,
    currentlyOnline: false,
    lastActive: null,
    periods: [],
    daily: [{ date: '2026-12-26', onlineSeconds: 0 }],
    ...over,
  }
}

describe('nezha online history mapping', () => {
  it('maps ISO timestamps and the API shape onto the model', () => {
    const raw: NezhaOnlineHistory = {
      server_id: 3,
      server_name: 'edge-1',
      days: 7,
      max_days: 30,
      timezone: 'Asia/Shanghai',
      tz_offset: 28800,
      window_start: '2026-12-20T16:00:00Z',
      window_end: '2026-12-27T16:00:00Z',
      total_online_seconds: 90_000,
      online_rate: 14.88,
      currently_online: true,
      last_active: '2026-12-27T15:00:00Z',
      periods: [{ start: '2026-12-27T01:00:00Z', end: '2026-12-27T02:00:00Z', ongoing: false }],
      daily: [{ date: '2026-12-27', online_seconds: 3600 }],
    }
    expect(mapOnlineHistory(raw)).toEqual({
      days: 7,
      maxDays: 30,
      timezone: 'Asia/Shanghai',
      tzOffset: 28800,
      windowStart: Date.parse('2026-12-20T16:00:00Z'),
      windowEnd: Date.parse('2026-12-27T16:00:00Z'),
      totalOnlineSeconds: 90_000,
      onlineRate: 14.88,
      currentlyOnline: true,
      lastActive: Date.parse('2026-12-27T15:00:00Z'),
      periods: [{ start: Date.parse('2026-12-27T01:00:00Z'), end: Date.parse('2026-12-27T02:00:00Z'), ongoing: false }],
      daily: [{ date: '2026-12-27', onlineSeconds: 3600 }],
    })
  })

  it('treats a missing list and Go zero last_active as empty / never', () => {
    const mapped = mapOnlineHistory({ last_active: '0001-01-01T00:00:00Z', periods: null, daily: null })
    expect(mapped.lastActive).toBeNull()
    expect(mapped.periods).toEqual([])
    expect(mapped.daily).toEqual([])
  })

  it('drops periods that end before they start', () => {
    const mapped = mapOnlineHistory({
      periods: [
        { start: '2026-12-27T01:00:00Z', end: '2026-12-27T01:00:00Z' },
        { start: '2026-12-27T02:00:00Z', end: '2026-12-27T01:00:00Z' },
        { start: '2026-12-27T01:00:00Z', end: '2026-12-27T02:00:00Z' },
      ],
    })
    expect(mapped.periods).toHaveLength(1)
  })

  it('requests days explicitly and returns null when the endpoint is absent', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      return new Response(
        JSON.stringify(
          url.includes('online-history')
            ? { success: true, data: { days: 1, max_days: 7, window_start: '2026-12-26T00:00:00Z', window_end: '2026-12-27T00:00:00Z' } }
            : { success: false, error: 'not found' },
        ),
        { status: 200 },
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const result = await nezha.loadOnlineHistory!('7', 1)
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/server/7/online-history?days=1')
    expect(result).toMatchObject({ days: 1, maxDays: 7 })
  })

  it('returns null for an error envelope or a network failure', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ success: false, error: 'unauthorized' }), { status: 200 }))
    expect(await nezha.loadOnlineHistory!('7', 7)).toBeNull()
    vi.stubGlobal('fetch', async () => {
      throw new Error('offline')
    })
    expect(await nezha.loadOnlineHistory!('7', 7)).toBeNull()
  })
})

describe('panel time zone helpers', () => {
  it('finds the panel-local midnight and formats its date and clock', () => {
    const start = zonedDayStart('2026-12-27', 'Asia/Shanghai')
    expect(new Date(start).toISOString()).toBe('2026-12-26T16:00:00.000Z')
    expect(zonedDate(start, 'Asia/Shanghai')).toBe('2026-12-27')
    expect(zonedClock(start, 'Asia/Shanghai', true)).toBe('00:00:00')
    expect(zonedDate(Date.parse('2026-12-27T15:59:59Z'), 'Asia/Shanghai')).toBe('2026-12-27')
  })

  it('clips a day window to the query range and measures wall-clock percentages', () => {
    const start = Date.parse('2026-12-26T12:00:00Z')
    const end = Date.parse('2026-12-27T12:00:00Z')
    const first = buildDayWindow('2026-12-26', start, end, 'UTC')
    expect(first).toMatchObject({ seconds: 12 * 3600, leftPct: 50, rightPct: 100 })
    const second = buildDayWindow('2026-12-27', start, end, 'UTC')
    expect(second).toMatchObject({ seconds: 12 * 3600, leftPct: 0, rightPct: 50 })
  })
})

describe('daily online rows and periods', () => {
  it('splits a period across midnight into two clipped segments', () => {
    const start = Date.parse('2026-12-26T00:00:00Z')
    const data = history({
      windowEnd: start + 2 * DAY,
      daily: [
        { date: '2026-12-26', onlineSeconds: 3600 },
        { date: '2026-12-27', onlineSeconds: 3600 },
      ],
      periods: [{ start: start + 23 * HOUR, end: start + 25 * HOUR, ongoing: false }],
    })
    const rows = buildOnlineDayRows(data)
    expect(rows[0].segments).toHaveLength(1)
    expect(rows[0].segments[0].leftPct).toBeCloseTo((23 / 24) * 100, 5)
    expect(rows[0].segments[0].widthPct).toBeCloseTo((1 / 24) * 100, 5)
    expect(rows[1].segments[0].leftPct).toBe(0)
    expect(rows[1].segments[0].widthPct).toBeCloseTo((1 / 24) * 100, 5)
    expect(rows[1].segments[0].seconds).toBe(3600)
  })

  it('marks only the last piece of an ongoing period as live', () => {
    const start = Date.parse('2026-12-26T00:00:00Z')
    const data = history({
      windowEnd: start + 2 * DAY,
      days: 2,
      daily: [
        { date: '2026-12-26', onlineSeconds: 3600 },
        { date: '2026-12-27', onlineSeconds: 3600 },
      ],
      periods: [{ start: start + 23 * HOUR, end: start + 2 * DAY, ongoing: true }],
    })
    const rows = buildOnlineDayRows(data)
    expect(rows[0].segments[0].ongoing).toBe(false)
    expect(rows[1].segments[0].ongoing).toBe(true)
  })

  it('groups online periods newest-first and drops days without segments', () => {
    const start = Date.parse('2026-12-26T00:00:00Z')
    const data = history({
      windowEnd: start + 2 * DAY,
      daily: [
        { date: '2026-12-26', onlineSeconds: 3600 },
        { date: '2026-12-27', onlineSeconds: 0 },
      ],
      periods: [{ start: start + 2 * HOUR, end: start + 3 * HOUR, ongoing: false }],
    })
    const groups = buildOnlineGroups(buildOnlineDayRows(data))
    expect(groups.map((g) => g.date)).toEqual(['2026-12-26'])
    expect(groups[0].total).toBe(3600)
  })
})

describe('offline period complement', () => {
  it('fills the gaps around online periods, within the window only', () => {
    const start = Date.parse('2026-12-26T00:00:00Z')
    const data = history({
      periods: [
        { start: start + HOUR, end: start + 2 * HOUR, ongoing: false },
        { start: start + 3 * HOUR, end: start + 4 * HOUR, ongoing: false },
      ],
    })
    const groups = buildOfflineGroups(data)
    expect(groups).toHaveLength(1)
    expect(groups[0].segments.map((s) => [s.start - start, s.end - start])).toEqual([
      [0, HOUR],
      [2 * HOUR, 3 * HOUR],
      [4 * HOUR, DAY],
    ])
    expect(groups[0].total).toBe(DAY / 1000 - 2 * 3600)
    expect(groups[0].segments[2].ongoing).toBe(true)
  })

  it('does not call the last gap ongoing while the server is online', () => {
    const start = Date.parse('2026-12-26T00:00:00Z')
    const data = history({
      currentlyOnline: true,
      periods: [{ start: start, end: start + DAY, ongoing: true }],
    })
    expect(buildOfflineGroups(data)).toEqual([])
  })

  it('merges overlapping and adjacent-input periods for the complement', () => {
    const start = Date.parse('2026-12-26T00:00:00Z')
    const merged = mergePeriods([
      { start: start + 5 * HOUR, end: start + 6 * HOUR, ongoing: false },
      { start: start + HOUR, end: start + 3 * HOUR, ongoing: false },
      { start: start + 2 * HOUR, end: start + 4 * HOUR, ongoing: false },
    ])
    expect(merged.map((p) => p.end - p.start)).toEqual([3 * HOUR, HOUR])
  })
})
