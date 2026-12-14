import { atom, read, set, Stack, Select, Input, Button, Row, Text, Switch, Callout } from 'orca'
import { calendars, describe, weekdays, type Calendar, type Config } from './model.ts'

const units = { seconds: 1, minutes: 60, hours: 3600 }
const calendarModes = ['Hourly', 'Daily', 'Weekly', 'Monthly', 'Custom calendar']
const modes = ['Manual only', 'Interval', ...calendarModes, 'At login']
const choices = (labels: string[]) => labels.map((value) => ({ value, label: value }))
const pad = (n: number) => String(n).padStart(2, '0')
const months = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

function kind(r: Calendar) {
  if (r.Month != null || r.Minute == null || (r.Day != null && r.Weekday != null))
    return 'Custom calendar'
  if (r.Hour == null) return r.Day == null && r.Weekday == null ? 'Hourly' : 'Custom calendar'
  return r.Day != null ? 'Monthly' : r.Weekday != null ? 'Weekly' : 'Daily'
}
function ruleFor(mode: string, r: Calendar): Calendar {
  if (mode === 'Custom calendar') return r
  const Minute = r.Minute ?? 0,
    Hour = r.Hour ?? 9
  if (mode === 'Hourly') return { Minute }
  if (mode === 'Weekly') return { Hour, Minute, Weekday: r.Weekday ?? 1 }
  if (mode === 'Monthly') return { Hour, Minute, Day: r.Day ?? 1 }
  return { Hour, Minute }
}
function initial(c: Config) {
  const rules = calendars(c)
  const seconds = c.StartInterval ?? 900
  const unit = seconds % 3600 === 0 ? 'hours' : seconds % 60 === 0 ? 'minutes' : 'seconds'
  const mode =
    rules.length > 1
      ? 'Custom calendar'
      : rules.length
        ? kind(rules[0])
        : c.StartInterval
          ? 'Interval'
          : c.RunAtLoad
            ? 'At login'
            : 'Manual only'
  return {
    mode,
    rules: rules.length ? rules : [{ Hour: 9, Minute: 0 } as Calendar],
    interval: String(seconds / units[unit]),
    unit,
    extraInterval: !!(rules.length && c.StartInterval),
    login: !!c.RunAtLoad,
    index: 0,
    original: c,
  }
}
const state = atom(initial({ Label: '' }))
export function beginSchedule(c: Config = { Label: '' }) {
  set(state, initial(c))
}
type Draft = ReturnType<typeof initial>
function update(p: Partial<Draft>) {
  set(state, { ...read(state), ...p })
}

function config(f: Draft) {
  const calendar = calendarModes.includes(f.mode)
  const timed = f.mode === 'Interval' || (calendar && f.extraInterval)
  const seconds = Number(f.interval) * units[f.unit as keyof typeof units]
  if (timed && (!/^\d+$/.test(f.interval.trim()) || seconds < 1 || seconds > 2147483647))
    throw Error('Enter a positive whole interval up to 2,147,483,647 seconds.')
  return {
    StartInterval: timed ? seconds : undefined,
    StartCalendarInterval: calendar
      ? f.rules.length === 1 && !Array.isArray(f.original.StartCalendarInterval)
        ? f.rules[0]
        : f.rules
      : undefined,
    RunAtLoad: f.mode === 'At login' || (f.mode !== 'Manual only' && f.login),
  }
}
export function schedulePatch() {
  const f = read(state),
    next = config(f)
  const patch: Record<string, unknown> = {}
  for (const key of ['StartInterval', 'StartCalendarInterval', 'RunAtLoad'] as const) {
    const old = key === 'RunAtLoad' ? !!f.original.RunAtLoad : f.original[key]
    if (JSON.stringify(old) !== JSON.stringify(next[key])) patch[key] = next[key] ?? null
  }
  return patch
}

export function Schedule({ keep }: { keep?: boolean }) {
  const f = read(state),
    calendar = calendarModes.includes(f.mode)
  const r = f.rules[f.index],
    custom = f.mode === 'Custom calendar'
  const changeRule = (rule: Calendar) =>
    update({ rules: f.rules.map((v, i) => (i === f.index ? rule : v)) })
  function changeMode(mode: string) {
    if (calendarModes.includes(mode)) {
      const rules = f.rules.map((v) => ruleFor(mode, v))
      update({ mode, rules, index: 0 })
    } else
      update({
        mode,
        index: 0,
        extraInterval: false,
        login: mode === 'At login' || (mode !== 'Manual only' && f.login),
      })
  }
  function field(
    key: keyof Calendar,
    label: string,
    from: number,
    count: number,
    format: (n: number) => string = String,
  ) {
    const options = Array.from({ length: count }, (_, i) => ({
      value: String(i + from),
      label: format(i + from),
    }))
    if (custom) options.unshift({ value: 'any', label: 'Any' })
    const value = r[key]
    return (
      <Select
        label={label}
        options={options}
        value={value == null ? 'any' : String(key === 'Weekday' ? value % 7 : value)}
        onChange={(v) => {
          const next = { ...r }
          if (v === 'any') delete next[key]
          else next[key] = Number(v)
          changeRule(next)
        }}
      />
    )
  }
  let preview = '',
    error = ''
  try {
    const next = config(f)
    preview = describe({ ...f.original, ...next, KeepAlive: keep ?? f.original.KeepAlive })
  } catch (e) {
    error = (e as Error).message
  }
  return (
    <Stack gap="sm">
      <Select label="Schedule" options={choices(modes)} value={f.mode} onChange={changeMode} />
      {calendar && (
        <Stack gap="sm">
          {f.rules.length > 1 && (
            <Select
              label="Calendar entries"
              value={String(f.index)}
              options={f.rules.map((v, i) => ({
                value: String(i),
                label: i + 1 + ' · ' + describe({ Label: '', StartCalendarInterval: v }),
              }))}
              onChange={(v) => update({ index: Number(v) })}
            />
          )}
          {custom && field('Month', 'Month', 1, 12, (n) => months[n - 1])}
          {(custom || f.mode === 'Monthly') && field('Day', 'Day of month', 1, 31)}
          {(custom || f.mode === 'Weekly') && field('Weekday', 'Day of week', 0, 7, (n) => weekdays[n])}
          {r.Day != null && r.Weekday != null && <Text muted>Runs when either day matches.</Text>}
          {f.mode !== 'Hourly' && field('Hour', 'Hour', 0, 24, pad)}
          {field('Minute', 'Minute', 0, 60, pad)}
          <Row wrap>
            <Button
              size="sm"
              icon="add"
              onPress={() => update({ rules: [...f.rules, { ...r }], index: f.rules.length })}
            >
              Add time
            </Button>
            {f.rules.length > 1 && (
              <Button
                size="sm"
                onPress={() =>
                  update({
                    rules: f.rules.filter((_, i) => i !== f.index),
                    index: 0,
                  })
                }
              >
                Remove time
              </Button>
            )}
          </Row>
          <Switch
            label="Also repeat at an interval"
            checked={f.extraInterval}
            onChange={(extraInterval) => update({ extraInterval })}
          />
        </Stack>
      )}
      {(f.mode === 'Interval' || (calendar && f.extraInterval)) && (
        <Stack gap="sm">
          <Input label="Every" value={f.interval} onChange={(interval) => update({ interval })} />
          <Select
            label="Unit"
            options={choices(Object.keys(units))}
            value={f.unit}
            onChange={(unit) => update({ unit })}
          />
        </Stack>
      )}
      {(calendar || f.mode === 'Interval') && (
        <Switch label="Also run at load" checked={f.login} onChange={(login) => update({ login })} />
      )}
      {f.mode === 'At login' && <Text muted>Runs at login and whenever the agent is loaded.</Text>}
      {error ? (
        <Text tone="danger">{error}</Text>
      ) : (
        <Callout title="Schedule preview">{preview.slice(0, 800)}</Callout>
      )}
    </Stack>
  )
}
