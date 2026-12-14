import {
  atom,
  read,
  set,
  plugin,
  Button,
  IconButton,
  Heading,
  Text,
  Stack,
  Row,
  Input,
  Switch,
  Select,
  Card,
  Callout,
  EmptyState,
  Spinner,
  Badge,
  Tab,
  Tabs,
  CodeView,
  KeyValue,
  Separator,
  type PanelContext,
  type JsonValue,
  type Tone,
} from 'orca'
import {
  describe,
  scheduleGroups,
  scheduleGroup,
  compareSchedule,
  statuses,
  type Detail,
  type Job,
} from './model.ts'
import { Form, begin, options, payload } from './form.tsx'

const jobs = atom<Job[]>([]),
  busy = atom(false),
  ready = atom(false),
  notice = atom(''),
  error = atom('')
const query = atom(''),
  filters = atom(false),
  page = atom(0),
  mode = atom(''),
  tab = atom('Overview')
const pref = atom(
  'preferences',
  { system: false, auto: true, sortBy: 'Frequency', filter: 'All', stars: [] as string[], only: false },
  { persist: 'plugin' },
)
const selected = atom<Job | null>(null),
  detail = atom<Detail | null>(null),
  editing = atom(false)
const historyRows = atom<string[] | null>(null)
const loadingHistory = atom(false)
const lastOnly = atom(false)
let historyRequest = 0
const stream = atom('stdout'),
  log = atom(''),
  warnings = atom<string[]>([])
const confirm = atom<{ text: string; go: () => Promise<void> } | null>(null)
function preferences(p: Partial<ReturnType<typeof prefs>>) {
  set(pref, { ...prefs(), ...p })
  set(page, 0)
}
function prefs() {
  const p = read(pref)
  return { ...p, sortBy: p.sortBy ?? 'Frequency' }
}
function request<T>(op: string, j?: Job | null, extra: object = {}) {
  return plugin.request('jobs', { op, path: j?.path ?? '', rev: j?.rev ?? '', ...extra } as JsonValue, {
    timeoutMs: op === 'Events' ? 55000 : 30000,
  }) as Promise<T>
}
function message(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}
let generation = 0
let polling = false
async function perform(fn: () => Promise<void>) {
  if (read(busy)) return
  generation++
  set(busy, true)
  set(error, '')
  set(notice, '')
  try {
    await fn()
  } catch (e) {
    set(confirm, null)
    set(error, message(e))
  } finally {
    set(busy, false)
    set(ready, true)
  }
}
function resetLogs() {
  historyRequest++
  set(historyRows, null)
  set(loadingHistory, false)
  set(lastOnly, false)
  set(log, '')
}
async function loadHistory(j: Job) {
  const id = ++historyRequest
  set(loadingHistory, true)
  try {
    const rows = await request<string[]>('Events', j)
    if (id === historyRequest) set(historyRows, rows)
  } catch (e) {
    if (id === historyRequest) set(historyRows, [message(e)])
  } finally {
    if (id === historyRequest) set(loadingHistory, false)
  }
}
function close() {
  resetLogs()
  generation++
  set(selected, null)
  set(detail, null)
  set(editing, false)
  set(confirm, null)
  set(mode, '')
  set(error, '')
  set(tab, 'Overview')
}
async function logs() {
  const id = generation
  const channel = read(stream),
    last = read(lastOnly)
  let output: string
  try {
    output = await request<string>('Logs', read(selected), { stream: channel, lastOnly: last })
  } catch (e) {
    output = message(e)
  }
  if (generation === id && read(stream) === channel && read(lastOnly) === last) set(log, output)
}
async function refresh() {
  const id = generation
  const data = await request<{ jobs: Job[]; warnings: string[] }>('List', null, {
    system: prefs().system,
  })
  if (generation !== id) return
  set(jobs, data.jobs)
  set(warnings, data.warnings)
  set(error, '')
  const old = read(selected)
  if (old) {
    const j = data.jobs.find((v) => v.path === old.path)
    if (!j || !j.rev) {
      close()
      set(error, 'Job disappeared or became unreadable.')
      return
    }
    if (old.rev !== j.rev) {
      const updated = await request<Detail>('Detail', j)
      if (generation !== id) return
      set(lastOnly, false)
      set(detail, updated)
    }
    set(selected, j)
    if (read(tab) === 'Logs') await logs()
  }
}
async function navigate(intent: string) {
  if (read(editing) || read(confirm)) {
    if (intent !== 'refresh') set(notice, 'Finish the current edit or confirmation first.')
    return
  }
  if (intent !== 'refresh') {
    close()
    if (intent === 'create') {
      begin()
      set(editing, true)
      if (!read(jobs).length) await refresh()
      return
    }
    if (intent === 'search' || intent === 'run') {
      set(query, '')
      set(page, 0)
      set(mode, intent)
    }
  }
  await refresh()
}
export function setup(ctx: PanelContext) {
  void perform(async () => navigate((await plugin.request('intent')) as string))
  ctx.subscriptions.push(
    plugin.on(
      'navigate',
      () =>
        void perform(async () => navigate(((await plugin.request('intent')) as string) || 'refresh')),
    ),
  )
  let last = Date.now()
  const timer = setInterval(() => {
    if (
      polling ||
      menuOpen ||
      !read(ctx.visible) ||
      !prefs().auto ||
      read(editing) ||
      read(confirm) ||
      read(busy)
    )
      return
    if (Date.now() - last < (read(tab) === 'Logs' ? 4000 : 15000)) return
    last = Date.now()
    const id = generation
    polling = true
    void refresh()
      .catch((e) => {
        if (generation === id) set(error, message(e))
      })
      .finally(() => {
        polling = false
      })
  }, 2000)
  return () => clearInterval(timer)
}
function view(j: Job, t = 'Overview') {
  void perform(async () => {
    const d = await request<Detail>('Detail', j)
    set(detail, d)
    set(selected, j)
    resetLogs()
    set(tab, t)
    set(stream, 'stdout')
    if (t === 'Logs') await logs()
  })
}
function edit(j: Job, mode: 'Edit' | 'Duplicate' | 'XML' | 'Schedule' = 'Edit') {
  void perform(async () => {
    const d = await request<Detail>('Detail', j)
    begin(d, mode === 'Duplicate', mode === 'XML', mode === 'Schedule')
    set(selected, j)
    set(detail, d)
    set(editing, true)
  })
}
function review() {
  try {
    const extra = payload(),
      j = read(selected)
    set(error, '')
    set(confirm, {
      text:
        extra.scheduleOnly && j
          ? j.label +
            ' · ' +
            j.schedule +
            ' → ' +
            describe({ ...read(detail)!.config, ...extra.patch }).slice(0, 1000) +
            (j.loaded
              ? '. Saving reloads this service and may start it immediately.'
              : '. Save this schedule?')
          : 'Save ' +
            ('patch' in extra ? extra.patch?.Label : j?.label || 'new XML job') +
            '? Loading or replacing a service can stop a process and run its command immediately. Review paths, environment and triggers first.',
      go: async () => {
        const result = await request<string>('Save', j, extra)
        close()
        set(notice, result)
        set(query, '')
        set(page, 0)
        await refresh()
      },
    })
  } catch (e) {
    set(error, message(e))
  }
}
const prompts: Record<string, string> = {
  'Enable logging':
    'Save discarded or unconfigured streams in private log files? Existing log paths are preserved. Reloading a loaded service can stop and restart it. Files grow until you clear them.',
  'Disable logging':
    'Restore previous output destinations? Saved logs will remain on disk. Reloading a loaded service can stop and restart it.',
  'Run now': 'Start this command now?',
  Restart: 'Kill the current process and start a new one?',
  Stop: 'Send SIGTERM? KeepAlive or another trigger may immediately restart it.',
  Disable: 'Prevent future loads? A loaded job stays registered. Unload it separately to stop it.',
  Enable: 'Allow loading? This does not register the job.',
  Load: 'Register this job? It may start immediately.',
  Unload: 'Unregister and stop this service until it is loaded again?',
  Delete: 'Unload and remove this plist? A private backup will be kept. Logs and scripts stay on disk.',
}
function act(op: string, j: Job) {
  if (op === 'Edit' || op === 'Duplicate') return edit(j, op)
  if (op === 'View logs') return view(j, 'Logs')
  if (prompts[op]) {
    generation++
    set(confirm, {
      text: j.label + ' · ' + prompts[op],
      go: async () => {
        const result = await request<string>(op, j)
        if (op === 'Delete') close()
        set(notice, result)
        await refresh()
        const current = read(selected)
        if (current && current.rev === j.rev) set(detail, await request<Detail>('Detail', current))
      },
    })
  } else
    void perform(async () =>
      set(
        notice,
        await request<string>(op, j, { stream: read(stream), text: op === 'Copy log' ? read(log) : '' }),
      ),
    )
}
let menuOpen = false
function actions(j: Job) {
  const items = ['View logs', 'Copy command', 'Copy Label', 'Open plist', 'Reveal in Finder']
  if (!j.locked) {
    items.unshift(
      ...(j.loaded
        ? [...(j.pid ? ['Stop'] : []), 'Restart', 'Unload']
        : j.disabled === false
          ? ['Load']
          : []),
      j.disabled ? 'Enable' : 'Disable',
      'Edit',
      'Duplicate',
    )
    items.push('Delete')
  }
  async function openMenu() {
    if (menuOpen || read(busy)) return
    generation++
    menuOpen = true
    try {
      const op = await plugin.request('menu', items, { timeoutMs: 120000 })
      if (typeof op === 'string' && items.includes(op)) act(op, j)
    } catch (e) {
      set(error, message(e))
    } finally {
      menuOpen = false
    }
  }
  return (
    <IconButton
      icon="more"
      label="More actions"
      variant="ghost"
      size="sm"
      disabled={read(busy)}
      onPress={openMenu}
    />
  )
}
function tools(j: Job) {
  const star = prefs().stars.includes(j.path)
  return (
    <Row gap="xs">
      <IconButton
        icon="star"
        size="sm"
        tone={star ? 'accent' : 'neutral'}
        label={star ? 'Remove favorite' : 'Add favorite'}
        variant={star ? 'solid' : 'ghost'}
        onPress={() =>
          preferences({
            stars: star ? prefs().stars.filter((s) => s !== j.path) : [...prefs().stars, j.path],
          })
        }
      />
      {!j.locked && (
        <IconButton
          icon="play"
          label="Run now"
          size="sm"
          variant="ghost"
          disabled={read(busy) || !j.loaded || !!j.pid}
          tooltip={!j.loaded ? 'Load this job first' : j.pid ? 'Already running' : 'Run now'}
          onPress={() => act('Run now', j)}
        />
      )}
      {actions(j)}
    </Row>
  )
}
const tones: Record<string, Tone> = {
  Running: 'success',
  Idle: 'accent',
  Failed: 'danger',
  Disabled: 'warning',
}
function status(j: Job) {
  return <Badge tone={tones[j.status] ?? 'neutral'}>{j.status}</Badge>
}
function when(j: Job) {
  return j.next
    ? new Date(j.next).toLocaleString('en-GB', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : ''
}
function scheduleControl(j: Job) {
  return j.locked ? (
    <Text muted size="xs">
      {j.schedule}
    </Text>
  ) : (
    <Row>
      <Button
        size="sm"
        variant="ghost"
        icon="edit"
        tooltip="Edit schedule"
        disabled={read(busy)}
        onPress={() => edit(j, 'Schedule')}
      >
        {j.schedule.length > 32 ? j.schedule.slice(0, 31) + '…' : j.schedule}
      </Button>
    </Row>
  )
}
function card(j: Job) {
  return (
    <Stack key={j.path} gap="xs">
      <Separator />
      {j.warning ? (
        <Text size="sm" weight="medium">
          {j.label}
        </Text>
      ) : (
        <Row justify="between" wrap>
          <Button
            variant="ghost"
            size="sm"
            tooltip={j.label.slice(0, 800)}
            disabled={!j.rev || read(busy)}
            onPress={() => view(j)}
          >
            {j.name.length > 21 ? j.name.slice(0, 20) + '…' : j.name}
          </Button>
          {j.rev && tools(j)}
        </Row>
      )}
      {j.name !== j.label && (
        <Text muted size="xs" truncate>
          {j.label.slice(0, 500)}
        </Text>
      )}
      {j.warning ? (
        <Row wrap>
          {status(j)}
          <Text tone="warning" size="sm">
            {j.warning.slice(0, 500)}
          </Text>
        </Row>
      ) : (
        <Stack gap="xs">
          <Row gap="xs" align="start" justify="between">
            <Text size="xs">{j.command || 'No command'}</Text>
            {j.command && (
              <IconButton
                icon="copy"
                label="Copy command"
                size="sm"
                variant="ghost"
                disabled={read(busy)}
                onPress={() => act('Copy command', j)}
              />
            )}
          </Row>
          {scheduleControl(j)}
          <Row gap="xs" wrap>
            {status(j)}
            <Text size="xs" muted>
              {[
                j.pid ? 'PID ' + j.pid : '',
                j.signal
                  ? 'Last · ' + j.signal
                  : j.exit == null
                    ? ''
                    : j.exit === 0
                      ? 'Last · Success (0)'
                      : 'Last · Failed (' + j.exit + ')',
                j.last ? 'Last ' + j.last : '',
                j.next ? 'Next · ' + when(j) : '',
                j.disabled && j.loaded ? 'Disabled for reload' : '',
                j.locked ? j.source + ' · Read-only' : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          </Row>
        </Stack>
      )}
    </Stack>
  )
}
function listing() {
  const p = prefs(),
    term = read(query).toLowerCase(),
    run = read(mode) === 'run'
  const list = read(jobs).filter(
    (j) =>
      (!run || (!j.locked && j.loaded && !j.pid)) &&
      (!p.only || p.stars.includes(j.path)) &&
      (p.filter === 'All' || p.filter === j.status) &&
      [j.label, j.name, j.command, j.path].some((s) => s.toLowerCase().includes(term)),
  )
  const byFrequency = p.sortBy === 'Frequency'
  const groups = byFrequency
    ? scheduleGroups
    : ['User agents', 'Shared agents', 'System daemons', 'Unparsed files']
  const groupOf = (j: Job) => (byFrequency ? scheduleGroup(j) : j.warning ? 3 : groups.indexOf(j.source))
  list.sort(
    (a, b) =>
      (byFrequency ? compareSchedule(a, b) : groupOf(a) - groupOf(b)) ||
      Number(p.stars.includes(b.path)) - Number(p.stars.includes(a.path)) ||
      (p.sortBy === 'Next run'
        ? (a.next ?? Infinity) - (b.next ?? Infinity)
        : p.sortBy === 'Status'
          ? a.status.localeCompare(b.status)
          : p.sortBy === 'Label'
            ? a.label.localeCompare(b.label)
            : 0) ||
      a.name.localeCompare(b.name),
  )
  const start = Math.min(read(page) * 15, Math.max(0, Math.floor((list.length - 1) / 15) * 15)),
    visible = list.slice(start, start + 15)
  return (
    <Stack gap="sm">
      <Row justify="between" wrap>
        <Heading>{run ? 'Run Job' : read(mode) === 'search' ? 'Search Jobs' : 'Launchd Jobs'}</Heading>
        <Row gap="xs">
          <IconButton
            icon="refresh"
            label="Refresh"
            variant="ghost"
            disabled={read(busy)}
            onPress={() => perform(refresh)}
          />
          <Button
            icon="add"
            size="sm"
            variant="solid"
            tone="accent"
            disabled={read(busy)}
            onPress={() => {
              generation++
              begin()
              set(editing, true)
              set(notice, '')
            }}
          >
            New job
          </Button>
        </Row>
      </Row>
      {read(mode) && (
        <Button size="sm" onPress={() => set(mode, '')}>
          All jobs
        </Button>
      )}
      <Input
        label="Search jobs"
        labelHidden
        type="search"
        placeholder="Search name, label or command"
        value={read(query)}
        onChange={(v) => {
          set(query, v)
          set(page, 0)
        }}
      />
      <Row justify="between">
        <Button icon="filter" variant="ghost" size="sm" onPress={() => set(filters, !read(filters))}>
          {p.filter === 'All' && !p.only ? 'Filters' : p.only ? 'Favorites · ' + p.filter : p.filter}
        </Button>
        <Text muted size="sm">
          {list.length} jobs
        </Text>
      </Row>
      {read(filters) && (
        <Card>
          <Stack gap="sm">
            <Select
              label="Status"
              value={p.filter}
              options={options(['All', ...statuses])}
              onChange={(filter) => preferences({ filter })}
            />
            <Select
              label="Sort by"
              value={p.sortBy}
              options={options(['Frequency', 'Label', 'Status', 'Next run'])}
              onChange={(sortBy) => preferences({ sortBy })}
            />
            <Switch label="Favorites only" checked={p.only} onChange={(only) => preferences({ only })} />
            <Switch
              label="Show system jobs"
              checked={p.system}
              disabled={read(busy)}
              onChange={(system) => {
                preferences({ system })
                void perform(refresh)
              }}
            />
            <Switch label="Auto-refresh" checked={p.auto} onChange={(auto) => preferences({ auto })} />
          </Stack>
        </Card>
      )}
      {read(warnings).map((w, i) => (
        <Text key={i} tone="warning">
          {w}
        </Text>
      ))}
      {!read(ready) ? (
        <Spinner label="Reading launchd" />
      ) : !list.length ? (
        <EmptyState
          icon="calendar"
          title="No jobs found"
          description="Check filters or create a user agent."
        />
      ) : (
        groups.map((s, index) => {
          const group = visible.filter((j) => groupOf(j) === index)
          return group.length ? (
            <Stack key={s} gap="sm">
              <Text size="sm" weight="semibold">
                {s}
              </Text>
              {group.map(card)}
            </Stack>
          ) : null
        })
      )}
      {list.length > 15 && (
        <Row wrap>
          <Button disabled={!start} onPress={() => set(page, start / 15 - 1)}>
            Previous
          </Button>
          <Button disabled={start + 15 >= list.length} onPress={() => set(page, start / 15 + 1)}>
            Next
          </Button>
        </Row>
      )}
    </Stack>
  )
}
function information(j: Job, d: Detail) {
  const c = d.config
  const xmlOK = d.xml.length <= 16384
  const path = read(stream) === 'stdout' ? c.StandardOutPath : c.StandardErrorPath
  const hasLog = !!path && path !== '/dev/null'
  const isCaptured = d.capturedStreams?.includes(read(stream))
  return (
    <Stack gap="sm">
      <Row justify="between">
        <Button size="sm" onPress={close} disabled={read(busy)}>
          Back
        </Button>
        {tools(j)}
      </Row>
      <Heading>{j.name}</Heading>
      <Text muted>{j.label}</Text>
      <Row wrap>
        {status(j)}
        <Text>
          {j.source}
          {j.locked ? ' · Read-only' : ''}
        </Text>
      </Row>
      <Tabs
        label="Job details"
        value={read(tab)}
        onChange={(v) => {
          set(tab, v)
          if (v === 'Logs') void perform(logs)
        }}
      >
        <Tab label="Overview" value="Overview">
          <Stack>
            <CodeView label="Command" code={d.command.slice(0, 60000) || '—'} wrap />
            {scheduleControl(j)}
            <KeyValue
              items={Object.entries({
                Domain: j.domain,
                Loaded: j.loaded,
                Disabled: j.disabled,
                PID: j.pid,
                Exit: j.exit,
                Runs: j.runs,
                'Last signal': j.signal,
                'Next calendar': when(j) || undefined,
                State: j.reason,
              }).map(([label, v]) => ({ label, value: v ?? 'Unavailable' }))}
            />
            <Text muted>Property list</Text>
            <Text>{j.path}</Text>
            <Separator />
            <Row justify="between" wrap>
              <Text weight="semibold">Run history</Text>
              <Button
                size="sm"
                icon="refresh"
                disabled={read(loadingHistory)}
                onPress={() => void loadHistory(j)}
              >
                {read(historyRows) ? 'Refresh history' : 'Load history'}
              </Button>
            </Row>
            <Text size="xs" muted>
              macOS journal · last 2 hours · up to 50 events. Inactive records show a state change. Exit
              codes may be unavailable.
            </Text>
            {read(loadingHistory) ? (
              <Spinner label="Reading macOS journal" />
            ) : read(historyRows)?.length === 0 ? (
              <Text muted>No recorded events in this period.</Text>
            ) : (
              read(historyRows)?.map((line, i) => (
                <Text size="xs" key={i}>
                  {line}
                </Text>
              ))
            )}
            <Separator />
            <Text weight="semibold">Plugin actions</Text>
            {d.history.length ? (
              d.history.map((s, i) => (
                <Text size="xs" key={i}>
                  {s}
                </Text>
              ))
            ) : (
              <Text muted>No recorded actions</Text>
            )}
          </Stack>
        </Tab>
        <Tab label="Configuration" value="Configuration">
          <Stack>
            {!j.locked && (
              <Button icon="edit" onPress={() => edit(j)}>
                Edit
              </Button>
            )}
            <CodeView
              label="Launch parameters"
              language="json"
              wrap
              code={JSON.stringify(c, null, 2).slice(0, 60000)}
            />
            <Text muted>Environment values are masked. See Raw plist for additional keys.</Text>
          </Stack>
        </Tab>
        <Tab label="Logs" value="Logs">
          <Stack>
            {!j.locked && d.canCapture && (
              <Switch
                label="Save output to files"
                disabled={read(busy)}
                checked={!!d.managed}
                onChange={(v) => act(v ? 'Enable logging' : 'Disable logging', j)}
              />
            )}
            {hasLog && !isCaptured && (
              <Text muted>Existing log · showing the file tail. Run boundaries unavailable.</Text>
            )}
            <Select
              label="Stream"
              value={read(stream)}
              options={options(['stdout', 'stderr'])}
              onChange={(v) => {
                set(log, '')
                set(lastOnly, false)
                set(stream, v)
                void perform(logs)
              }}
            />
            <Text muted>{path || 'No path configured'}</Text>
            {isCaptured && (
              <Select
                label="Show"
                options={options(['File tail', 'Last run'])}
                value={read(lastOnly) ? 'Last run' : 'File tail'}
                onChange={(v) => {
                  set(log, '')
                  set(lastOnly, v === 'Last run')
                  void perform(logs)
                }}
              />
            )}
            {isCaptured && read(lastOnly) && (
              <Text muted size="xs">
                Requires a dedicated plugin log and one completed run observed between refreshes.
              </Text>
            )}
            <Row wrap>
              <Button size="sm" onPress={() => act('Copy log', j)}>
                Copy log
              </Button>
              <Button size="sm" disabled={!hasLog} onPress={() => act('Open log', j)}>
                Open log
              </Button>
              <IconButton icon="refresh" label="Refresh logs" onPress={() => perform(logs)} />
            </Row>
            <CodeView code={read(log) || 'Select a stream'} maxHeight="lg" wrap />
          </Stack>
        </Tab>
        <Tab label="Raw plist" value="Raw plist">
          <Stack>
            {!j.locked && (
              <Button disabled={!xmlOK} icon="edit" onPress={() => edit(j, 'XML')}>
                Edit XML
              </Button>
            )}
            {!xmlOK && (
              <Text tone="warning">
                Above the 16 KiB editor limit. Open the plist externally for full access.
              </Text>
            )}
            <CodeView code={d.xml.slice(0, 60000)} language="xml" wrap maxHeight="lg" />
          </Stack>
        </Tab>
      </Tabs>
    </Stack>
  )
}
export default function Panel() {
  const j = read(selected),
    d = read(detail),
    ask = read(confirm)
  return (
    <Stack gap="sm">
      {read(error) && <Callout tone="danger">{read(error)}</Callout>}
      {read(notice) && <Callout tone="accent">{read(notice)}</Callout>}
      {ask ? (
        <Card>
          <Stack>
            <Text weight="semibold">Confirm action</Text>
            <Text>{ask.text}</Text>
            <Row>
              <Button disabled={read(busy)} onPress={() => set(confirm, null)}>
                Cancel
              </Button>
              <Button
                disabled={read(busy)}
                tone="danger"
                variant="solid"
                onPress={() =>
                  perform(async () => {
                    await ask.go()
                    set(confirm, null)
                  })
                }
              >
                Confirm
              </Button>
            </Row>
          </Stack>
        </Card>
      ) : read(editing) ? (
        <Form busy={read(busy)} cancel={close} save={review} />
      ) : j && d ? (
        information(j, d)
      ) : (
        listing()
      )}
    </Stack>
  )
}
