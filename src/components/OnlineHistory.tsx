import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { RefreshCw } from 'lucide-react'
import { adapter, useStore } from '@/app/store'
import { duration, formatNumber } from '@/core/format'
import type { OnlineHistory as OnlineHistoryData } from '@/core/model'
import {
  buildOfflineGroups,
  buildOnlineDayRows,
  buildOnlineGroups,
  nextDate,
  zonedClock,
  zonedDate,
  zonedDayStart,
  type OnlineDayRow,
  type OnlineSegment,
} from '@/core/online-history'

const DAY_OPTIONS = [1, 7, 30]
const PERIODS_INITIAL_DAYS = 3
const PERIODS_STEP = 10

type PeriodMode = 'online' | 'offline'

function SummaryCell({ label, children, sub }: { label: string; children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="min-w-0 py-5 md:px-5 md:first:pl-0">
      <p className="text-[13px] text-muted">{label}</p>
      <div className="mt-2 truncate text-[26px] leading-none font-light tracking-[-0.03em]">{children}</div>
      {sub && <p className="num mt-2 truncate text-[12px] text-muted">{sub}</p>}
    </div>
  )
}

function useDurationText() {
  const { t } = useTranslation()
  return (seconds: number) => {
    const d = duration(seconds)
    if (d.days > 0) return `${d.days}${t('unit.dayShort')} ${d.hours}${t('unit.hourShort')} ${d.minutes}${t('unit.minuteShort')}`
    if (d.hours > 0) return `${d.hours}${t('unit.hourShort')} ${d.minutes}${t('unit.minuteShort')}`
    return `${d.minutes}${t('unit.minuteShort')}`
  }
}

/** `24:00` for the midnight that ends a panel-local day, as in the official dashboard. */
function moment(ms: number, date: string, timeZone: string | undefined, withSeconds = false) {
  if (ms === zonedDayStart(nextDate(date), timeZone)) return withSeconds ? '24:00:00' : '24:00'
  return zonedClock(ms, timeZone, withSeconds)
}

function segmentTitle(segment: OnlineSegment, date: string, timeZone: string | undefined, ongoingLabel: string, dur: string) {
  const end = segment.ongoing ? ongoingLabel : moment(segment.end, date, timeZone, true)
  return `${moment(segment.start, date, timeZone, true)} → ${end} · ${dur}`
}

function DayRow({ row, timeZone, label }: { row: OnlineDayRow; timeZone: string | undefined; label: (seconds: number) => string }) {
  const { t } = useTranslation()
  const shade = {
    backgroundImage: 'repeating-linear-gradient(135deg, transparent, transparent 3px, var(--line-strong) 3px, var(--line-strong) 4px)',
  }
  return (
    <div className="rounded-[8px] bg-wash px-3 py-2.5">
      <div className="flex items-baseline justify-between gap-2 text-[12px]">
        <span className="num">{row.date}</span>
        <span className="num text-muted">{label(row.onlineSeconds)}</span>
      </div>
      <div className="relative mt-2 h-2 overflow-hidden rounded-full bg-line">
        {row.window.leftPct > 0 && (
          <span aria-hidden title={t('online.outsideWindow')} className="absolute inset-y-0 left-0" style={{ width: `${row.window.leftPct}%`, ...shade }} />
        )}
        {row.window.rightPct < 100 && (
          <span aria-hidden title={t('online.notRecorded')} className="absolute inset-y-0 right-0" style={{ width: `${100 - row.window.rightPct}%`, ...shade }} />
        )}
        {row.segments.map((segment, i) => (
          <span
            key={i}
            className="absolute inset-y-0 rounded-full bg-sage-text"
            style={{ left: `${segment.leftPct}%`, width: `${segment.widthPct}%`, minWidth: 2 }}
            title={segmentTitle(segment, row.date, timeZone, t('online.ongoing'), label(segment.seconds))}
          />
        ))}
        {[25, 50, 75].map((p) => (
          <span key={p} aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-line-strong" style={{ left: `${p}%` }} />
        ))}
      </div>
      <div aria-hidden className="num mt-1 flex justify-between text-[9px] leading-none text-muted">
        {[0, 6, 12, 18, 24].map((hour) => (
          <span key={hour}>{hour}</span>
        ))}
      </div>
    </div>
  )
}

export function OnlineHistory({ nodeId }: { nodeId: string }) {
  const { t } = useTranslation()
  const loggedIn = useStore((s) => s.session.loggedIn)
  const [days, setDays] = useState(DAY_OPTIONS[0])
  const [data, setData] = useState<OnlineHistoryData | null>(null)
  const [nonce, setNonce] = useState(0)
  const [mode, setMode] = useState<PeriodMode>('online')
  const [visibleGroups, setVisibleGroups] = useState(PERIODS_INITIAL_DAYS)
  const fmtDuration = useDurationText()

  useEffect(() => {
    if (!loggedIn && days !== 1) setDays(1)
  }, [loggedIn, days])

  useEffect(() => {
    const load = adapter.loadOnlineHistory
    if (!load) return
    let cancelled = false
    load(nodeId, loggedIn ? days : 1)
      .then((result) => {
        if (cancelled) return
        setData(result)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [nodeId, days, loggedIn, nonce])

  useEffect(() => {
    const timer = window.setInterval(() => setNonce((n) => n + 1), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const rows = useMemo(() => (data ? buildOnlineDayRows(data) : []), [data])
  const onlineGroups = useMemo(() => buildOnlineGroups(rows), [rows])
  const offlineGroups = useMemo(() => (data ? buildOfflineGroups(data) : []), [data])

  if (!data) return null

  const timeZone = data.timezone || undefined
  const maxDays = loggedIn ? (data.maxDays || 30) : 1
  const groups = mode === 'online' ? onlineGroups : offlineGroups
  const shownGroups = groups.slice(0, visibleGroups)
  const range = `${zonedDate(data.windowStart, timeZone).slice(5)} – ${zonedDate(data.windowEnd, timeZone).slice(5)}`
  const offlineSeconds = Math.max(0, Math.round((data.windowEnd - data.windowStart) / 1000) - data.totalOnlineSeconds)
  const today = zonedDate(Date.now(), timeZone)
  const rate = Math.max(0, Math.min(100, data.onlineRate))

  return (
    <section className="mt-16" aria-label={t('online.title')}>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="mr-auto text-[24px] font-light tracking-[-0.02em]">{t('online.title')}</h2>
        <div className="scroll-x flex gap-0.5" role="group">
          {DAY_OPTIONS.map((option) => {
            const locked = option > maxDays
            return (
              <button
                key={option}
                type="button"
                className={`pill min-h-8 px-3 disabled:opacity-40 ${locked ? 'cursor-not-allowed' : ''}`}
                aria-pressed={days === option}
                aria-disabled={locked || undefined}
                disabled={locked}
                title={locked ? t('online.guestHint') : undefined}
                onClick={() => {
                  if (locked) return
                  setDays(option)
                  setVisibleGroups(PERIODS_INITIAL_DAYS)
                }}
              >
                {t('node.rangeDays', { count: option })}
              </button>
            )
          })}
        </div>
        <button type="button" className="icon-btn" aria-label={t('node.refresh')} title={t('node.refresh')} onClick={() => setNonce((n) => n + 1)}>
          <RefreshCw size={16} strokeWidth={1.6} />
        </button>
      </div>

      <div className="mt-5 grid grid-cols-2 border-y border-line md:grid-cols-4 md:divide-x md:divide-line">
        <SummaryCell label={t('online.rate')}>
          <span className="num">{formatNumber(data.onlineRate, 1)}%</span>
          <div className="mt-3 h-1 w-24 overflow-hidden rounded-full bg-wash">
            <div className="h-full rounded-full bg-sage-text" style={{ width: `${rate}%` }} />
          </div>
        </SummaryCell>
        <SummaryCell label={t('online.totalOnline')} sub={range}>
          <span className="num">{fmtDuration(data.totalOnlineSeconds)}</span>
        </SummaryCell>
        <SummaryCell label={t('online.totalOffline')} sub={range}>
          <span className="num">{fmtDuration(offlineSeconds)}</span>
        </SummaryCell>
        <SummaryCell label={t('online.lastActive')} sub={data.lastActive ? zonedDate(data.lastActive, timeZone) : undefined}>
          <span className="num">{data.lastActive ? zonedClock(data.lastActive, timeZone, true) : t('online.never')}</span>
        </SummaryCell>
      </div>

      <div className="mt-10">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="eyebrow">{t('online.daily')}</h3>
          <span className="num text-[11px] text-muted">0:00 – 24:00{data.timezone ? ` · ${data.timezone}` : ''}</span>
        </div>
        <div className="mt-3 grid gap-2 md:grid-cols-2">
          {rows.map((row) => (
            <DayRow key={row.date} row={row} timeZone={timeZone} label={fmtDuration} />
          ))}
        </div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[10px] text-muted">
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden
              className="h-2 w-3 rounded-sm"
              style={{ backgroundImage: 'repeating-linear-gradient(135deg, transparent, transparent 3px, var(--line-strong) 3px, var(--line-strong) 4px)' }}
            />
            {t('online.outsideWindow')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="h-2 w-3 rounded-sm bg-sage-text" />
            {t('status.online')}
          </span>
        </div>
      </div>

      <div className="mt-10">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="eyebrow mr-auto">{mode === 'online' ? t('online.periods') : t('online.offlinePeriods')}</h3>
          <div className="flex rounded-full border border-line p-0.5" role="tablist">
            {(['online', 'offline'] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={mode === k}
                className={`h-7 rounded-full px-3 text-[12px] transition-colors ${mode === k ? 'bg-ink text-paper' : 'text-muted hover:text-ink'}`}
                onClick={() => {
                  setMode(k)
                  setVisibleGroups(PERIODS_INITIAL_DAYS)
                }}
              >
                {t(k === 'online' ? 'status.online' : 'status.offline')}
              </button>
            ))}
          </div>
        </div>

        {groups.length === 0 ? (
          <p className="mt-4 text-[13px] text-muted">{t('online.noData')}</p>
        ) : (
          <div className="mt-3 space-y-3">
            {shownGroups.map((group) => (
              <div key={group.date}>
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 pb-1.5 text-[12px]">
                  <span className="num">
                    {group.date.slice(5)}
                    {group.date === today && <span className="text-muted"> · {t('online.today')}</span>}
                  </span>
                  <span className="text-muted">
                    {t(mode === 'online' ? 'status.online' : 'status.offline')} <span className="num">{fmtDuration(group.total)}</span>
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {group.segments.map((segment, i) => (
                    <span
                      key={i}
                      title={segmentTitle(segment, group.date, timeZone, t('online.ongoing'), fmtDuration(segment.seconds))}
                      className={`num inline-flex max-w-full items-center gap-1.5 rounded-[6px] px-2 py-1.5 text-[12px] ${
                        segment.ongoing ? 'bg-sage/30 text-sage-text' : 'bg-wash text-muted'
                      }`}
                    >
                      {segment.ongoing && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />}
                      {moment(segment.start, group.date, timeZone)} → {segment.ongoing ? t('online.ongoing') : moment(segment.end, group.date, timeZone)}
                      <span className="text-muted">{fmtDuration(segment.seconds)}</span>
                    </span>
                  ))}
                </div>
              </div>
            ))}
            {groups.length > visibleGroups && (
              <button
                type="button"
                className="w-full rounded-md border border-dashed border-line py-1.5 text-[12px] text-muted hover:text-ink"
                onClick={() => setVisibleGroups((n) => n + PERIODS_STEP)}
              >
                {t('online.expandMore')}
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
