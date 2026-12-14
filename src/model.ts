export type Calendar = Partial<Record<'Hour' | 'Minute' | 'Month' | 'Day' | 'Weekday', number>>
export type Config = {
  Label: string
  Comment?: string
  Program?: string
  ProgramArguments?: string[]
  WorkingDirectory?: string
  EnvironmentVariables?: Record<string, string>
  StartInterval?: number
  StartCalendarInterval?: Calendar | Calendar[]
  KeepAlive?: boolean | Record<string, unknown>
  RunAtLoad?: boolean
  StandardOutPath?: string
  StandardErrorPath?: string
  Disabled?: boolean
}
export const statuses = ['Running', 'Idle', 'Disabled', 'Failed', 'Not loaded', 'Unknown'] as const
export type State = {
  status: (typeof statuses)[number]
  loaded: boolean | null
  disabled: boolean | null
  pid?: number
  signal?: string
  exit?: number
  reason?: string
  runs?: number
  last?: string
}
export type Job = State & {
  path: string
  rev: string
  label: string
  name: string
  source: string
  domain: string
  command: string
  frequency: number
  schedule: string
  next?: number
  warning?: string
  locked: boolean
}
export type Detail = {
  managed?: boolean
  capturedStreams?: string[]
  canCapture?: boolean
  config: Config
  xml: string
  command: string
  history: string[]
}
export type Operation = 'Run now' | 'Restart' | 'Stop' | 'Load' | 'Unload' | 'Disable' | 'Enable'
export const mask = '••••••••'
export const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
export function calendars(c: Config) {
  const v = c.StartCalendarInterval
  return v ? (Array.isArray(v) ? v : [v]) : []
}
export function describe(c: Config) {
  const parts: string[] = []
  const n = c.StartInterval
  if (n)
    parts.push('Every ' + (n % 3600 === 0 ? n / 3600 + ' h' : n % 60 === 0 ? n / 60 + ' min' : n + ' s'))
  for (const { Minute: m, Hour: h, Month, Day, Weekday: w } of calendars(c)) {
    const num = (i: number) => String(i).padStart(2, '0')
    const date = [Day ? 'day ' + Day : '', w != null ? weekdays[w % 7] : ''].filter(Boolean).join(' or ')
    const time =
      h == null
        ? m == null
          ? 'Every minute'
          : 'Hourly at :' + num(m)
        : m == null
          ? 'Every minute during ' + num(h) + ':00'
          : num(h) + ':' + num(m)
    parts.push(
      [Month ? 'Month ' + Month : '', date || (!Month && h != null ? 'Daily' : ''), time]
        .filter(Boolean)
        .join(' · '),
    )
  }
  if (c.RunAtLoad) parts.push('At load / login')
  if (c.KeepAlive) parts.push(typeof c.KeepAlive === 'object' ? 'Conditional keep alive' : 'Keep alive')
  if (
    [
      'WatchPaths',
      'QueueDirectories',
      'StartOnMount',
      'MachServices',
      'Sockets',
      'LaunchEvents',
      'StartOnDemand',
      'inetdCompatibility',
    ].some((k) => k in c)
  )
    parts.push('Event trigger')
  return parts.join(' · ') || 'Manual only'
}
// Local wall clock. Day and Weekday are alternatives, per launchd.plist(5).
export function nextCalendar(c: Config, from = new Date()) {
  let best = Infinity
  for (const x of calendars(c)) {
    if (!x || !Object.values(x).every(Number.isInteger)) continue
    const day = new Date(from)
    day.setHours(0, 0, 0, 0)
    days: for (let i = 0; i < 366 * 9 && +day < best; i++, day.setDate(day.getDate() + 1)) {
      if (x.Month != null && x.Month !== day.getMonth() + 1) continue
      if (
        (x.Day != null || x.Weekday != null) &&
        x.Day !== day.getDate() &&
        (x.Weekday == null || x.Weekday % 7 !== day.getDay())
      )
        continue
      for (let h = x.Hour ?? 0; h <= (x.Hour ?? 23); h++)
        for (let m = x.Minute ?? 0; m <= (x.Minute ?? 59); m++) {
          const t = new Date(+day)
          t.setHours(h, m, 0, 0)
          if (+t > +from && t.getHours() === h && t.getMinutes() === m) {
            best = Math.min(best, +t)
            break days
          }
        }
    }
  }
  return isFinite(best) ? best : undefined
}
export function command(c: Config) {
  const a = c.ProgramArguments || []
  const quote = (s: string) =>
    /^[a-zA-Z0-9_@%+=:,./-]+$/.test(s) ? s : "'" + s.replaceAll("'", "'\\''") + "'"
  if (c.Program && a.length && a[0] !== c.Program)
    return ['exec', '-a', a[0], c.Program, ...a.slice(1)].map(quote).join(' ')
  return (a.length ? a : c.Program ? [c.Program] : []).map(quote).join(' ')
}

export const scheduleGroups = ['Manual only', 'Scheduled', 'At load / login & events', 'Unparsed files']
type ScheduleRow = Pick<Job, 'warning' | 'frequency' | 'schedule'>
export function scheduleGroup(job: ScheduleRow) {
  if (job.warning) return 3
  if (job.schedule === 'Manual only') return 0
  if (job.frequency > 0) return 1
  return 2
}
export function compareSchedule(a: ScheduleRow, b: ScheduleRow) {
  return scheduleGroup(a) - scheduleGroup(b) || a.frequency - b.frequency
}
