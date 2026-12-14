import { constants as F } from 'node:fs'
import {
  mkdir,
  open,
  readFile,
  writeFile,
  rename,
  link,
  unlink,
  lstat,
  readdir,
  realpath,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { argsFor, ctl, gui, inspect, overrides } from './launchctl.ts'
import { Capture, discarded } from './capture.ts'
import { journal } from './journal.ts'
import { runsPerDay } from './frequency.ts'
import { parse, prepare, redact, validateSchedule } from './plist.ts'
import { command, describe, nextCalendar, type Job, type Operation } from './model.ts'

const roots = [
  join(homedir(), 'Library/LaunchAgents'),
  '/Library/LaunchAgents',
  '/Library/LaunchDaemons',
]
const sources = ['User agents', 'Shared agents', 'System daemons']
const support = join(homedir(), 'Library/Application Support/avonar.launchd-jobs')
export type Request = {
  path: string
  rev: string
  op: string
  patch?: Record<string, unknown>
  raw?: string
  duplicate?: boolean
  load?: boolean
  stream?: string
  lastOnly?: boolean
}
async function regular(path: string) {
  const f = await open(path, F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK)
  try {
    if (!(await f.stat()).isFile()) throw Error('Expected a regular file.')
    return f
  } catch (e) {
    await f.close()
    throw e
  }
}
export async function tail(path?: string, mark?: ReturnType<Capture['mark']>) {
  if (path === '/dev/null') return 'Output discarded by /dev/null.'
  if (!path) return 'No log path configured.'
  if (!path.startsWith('/')) throw Error('Relative log path unavailable.')
  const f = await regular(path)
  try {
    const info = await f.stat()
    if (
      mark &&
      (info.ino !== mark.ino ||
        info.dev !== mark.dev ||
        info.size !== mark.size ||
        info.mtimeMs !== mark.mtime)
    )
      throw Error('Log changed. Refresh first.')
    const size = info.size,
      length = size - (mark?.start ?? 0)
    if (mark && !length) return 'No output during this run.'
    const b = Buffer.alloc(Math.min(length, 16384))
    const { bytesRead } = await f.read(b, 0, b.length, size - b.length)
    return (
      (length > b.length ? '… last 16 KiB\n' : '') + (b.toString('utf8', 0, bytesRead) || 'Empty file.')
    )
  } finally {
    await f.close()
  }
}
async function atomic(path: string, bytes: Buffer, replace: boolean, mode = 0o600) {
  const tmp = join(dirname(path), '.' + randomUUID() + '.tmp')
  const f = await open(tmp, 'wx', mode)
  try {
    try {
      await f.writeFile(bytes)
      await f.chmod(mode)
      await f.sync()
    } finally {
      await f.close()
    }
    if (replace) await rename(tmp, path)
    else await link(tmp, path)
  } finally {
    await unlink(tmp).catch(() => {})
  }
}
export class Jobs {
  private capture: Capture
  constructor(
    private dirs = roots,
    private data = support,
    private run = ctl,
  ) {
    this.capture = new Capture(data)
  }
  private index(path: string) {
    const i = this.dirs.indexOf(dirname(path))
    if (i < 0 || path !== join(this.dirs[i], basename(path)) || !path.endsWith('.plist'))
      throw Error('Outside LaunchAgents or LaunchDaemons.')
    return i
  }
  private async writable(path: string) {
    if (this.index(path) !== 0) throw Error('System jobs are read-only.')
    await mkdir(this.dirs[0], { recursive: true })
    if (
      (await realpath(this.dirs[0])) !== this.dirs[0] ||
      (await lstat(this.dirs[0])).uid !== process.getuid!()
    )
      throw Error('Unsafe LaunchAgents directory.')
  }
  private async file(path: string) {
    const i = this.index(path),
      f = await regular(path)
    try {
      const stat = await f.stat()
      if (stat.size > 4194304) throw Error('Plist exceeds 4 MiB.')
      const bytes = await f.readFile(),
        rev = createHash('sha256').update(bytes).digest('hex')
      const parsed = await parse(bytes)
      return { i, bytes, rev, parsed, stat, domain: i === 2 ? 'system' : gui }
    } finally {
      await f.close()
    }
  }
  private async disabled(domain: string) {
    try {
      return overrides(await this.run(['print-disabled', domain]))
    } catch {
      return null
    }
  }
  async list(system = false) {
    const result: Job[] = [],
      warnings: string[] = []
    const domains = new Map<string, Awaited<ReturnType<Jobs['disabled']>>>()
    for (const [i, dir] of this.dirs.entries()) {
      if (i && !system) continue
      const domain = i === 2 ? 'system' : gui
      if (!domains.has(domain)) domains.set(domain, await this.disabled(domain))
      const map = domains.get(domain)
      if (!map) warnings.push('Disabled overrides unavailable for ' + domain)
      let files: string[]
      try {
        files = (await readdir(dir)).filter((n) => n.endsWith('.plist'))
      } catch (e: any) {
        if (e.code !== 'ENOENT') warnings.push(dir + ': ' + e.code)
        continue
      }
      const queue = files.slice()
      await Promise.all(
        Array.from({ length: Math.min(5, queue.length) }, async () => {
          while (queue.length) {
            const path = join(dir, queue.pop()!)
            const base = { path, domain, source: sources[i] }
            try {
              const {
                parsed: { c },
                rev,
                stat,
              } = await this.file(path)
              validateSchedule(c)
              const label = c.Label,
                disabled = map ? (map.get(label) ?? !!c.Disabled) : null
              const state = await inspect(domain, label, path, disabled, this.run)
              if (i === 0) await this.capture.observe(path, c, rev, state)
              result.push({
                ...base,
                ...state,
                label,
                rev,
                name: (
                  (typeof c.Comment === 'string' && c.Comment) ||
                  label.split('.').pop() ||
                  label
                ).slice(0, 120),
                command: command(c),
                frequency: runsPerDay(c),
                schedule: describe(c).slice(0, 220),
                next: state.loaded && !disabled ? nextCalendar(c) : undefined,
                locked:
                  i !== 0 || stat.uid !== process.getuid!() || stat.nlink !== 1 || state.loaded === null,
              })
            } catch (e: any) {
              result.push({
                ...base,
                label: basename(path),
                rev: '',
                name: basename(path),
                locked: true,
                warning: e.message,
                command: '',
                frequency: 0,
                schedule: '',
                loaded: null,
                disabled: null,
                status: 'Unknown',
              })
            }
          }
        }),
      )
    }
    return { jobs: result, warnings }
  }
  private async selected(q: Request) {
    const f = await this.file(q.path)
    if (q.rev !== f.rev) throw Error('File changed. Refresh and reopen it.')
    return f
  }
  // An unloaded label can still have an override shared with another plist.
  private async unique(label: string, except?: string) {
    for (const dir of this.dirs.slice(0, 2)) {
      let names: string[]
      try {
        names = await readdir(dir)
      } catch (e: any) {
        if (e.code === 'ENOENT') continue
        throw e
      }
      for (const name of names) {
        const path = join(dir, name)
        if (path === except || !name.endsWith('.plist')) continue
        const file = await this.file(path).catch(() => null)
        if (file?.parsed.c.Label === label) throw Error('Another agent already uses this label.')
      }
    }
  }
  private async current(q: Request) {
    await this.writable(q.path)
    const f = await this.selected(q)
    if (f.stat.uid !== process.getuid!() || f.stat.nlink !== 1)
      throw Error('Only singly linked files owned by you can be changed.')
    const label = f.parsed.c.Label,
      map = await this.disabled(gui)
    const state = await inspect(
      gui,
      label,
      q.path,
      map ? (map.get(label) ?? !!f.parsed.c.Disabled) : null,
      this.run,
    )
    if (state.loaded === null) throw Error(state.reason)
    if (!state.loaded || q.op === 'Enable' || q.op === 'Disable') await this.unique(label, q.path)
    return { ...f, state, label }
  }
  private async history() {
    try {
      return JSON.parse(await readFile(join(this.data, 'history.json'), 'utf8')) as {
        path: string
        line: string
      }[]
    } catch {
      return []
    }
  }
  async events(q: Request, signal: AbortSignal) {
    const { domain, parsed } = await this.selected(q)
    return journal(domain, parsed.c.Label, signal)
  }
  async detail(q: Request) {
    const { parsed } = await this.selected(q)
    return {
      ...redact(parsed),
      ...this.capture.status(q.path, parsed.c),
      command: command(parsed.c),
      history: (await this.history())
        .filter((x) => x.path === q.path)
        .map((x) => x.line)
        .slice(0, 30),
    }
  }
  async resource(q: Request) {
    const {
      parsed: { c },
    } = await this.selected(q)
    if (q.op === 'Copy Label') return c.Label
    if (q.op === 'Copy command') return command(c)
    if (q.op === 'Reveal in Finder' || q.op === 'Open plist') return q.path
    const path = q.stream === 'stderr' ? c.StandardErrorPath : c.StandardOutPath
    if (q.op === 'Open log') {
      if (discarded(path)) throw Error('No log file configured.')
      if (!path?.startsWith('/')) throw Error('No absolute log path.')
      await (await regular(path)).close()
      return path
    }
    if (q.lastOnly && path && !discarded(path)) {
      const mark = this.capture.mark(path, q.rev)
      const state = await inspect(gui, c.Label, q.path, null, this.run)
      if (!state.loaded || state.runs !== mark.runs || state.pid || state.status === 'Running')
        throw Error('Run state changed. Refresh after completion.')
      return tail(path, mark)
    }
    return tail(path)
  }
  async change(q: Request) {
    let path = q.path,
      action = q.op
    if (q.op === 'Enable logging' || q.op === 'Disable logging') {
      const original = await this.current(q)
      if (original.state.loaded && original.state.disabled !== false)
        throw Error('Enable or unload this service before editing.')
      const patch = await this.capture.patch(q.path, original.parsed.c, q.op === 'Enable logging')
      q = { path: q.path, rev: q.rev, op: 'Save', patch }
    }
    if (q.op === 'Save' || q.op === 'Delete') {
      const deleting = q.op === 'Delete'
      const old = q.path && !q.duplicate ? await this.current(q) : undefined
      if (deleting && !old) throw Error('Select a user job.')
      const base = old?.parsed ?? (q.path ? (await this.selected(q)).parsed : undefined)
      const next = deleting ? undefined : await prepare(base, q.patch ?? {}, q.raw, q.duplicate)
      const label = old?.label ?? next!.c.Label
      path = old ? q.path : join(this.dirs[0], label + '.plist')
      await this.writable(path)
      if (!old) {
        await this.unique(label)
        const state = await inspect(gui, label, path, null, this.run)
        if (state.loaded !== false) throw Error('Label in use or unavailable.')
      }
      const load = old ? old.state.loaded : q.load
      if (old && load && !deleting && old.state.disabled !== false)
        throw Error('Enable or unload this service before editing.')
      const invoke = (op: Operation) => this.run(argsFor(op, gui, label, path))
      if (old) {
        await mkdir(join(this.data, 'Backups'), { recursive: true, mode: 0o700 })
        await atomic(
          join(this.data, 'Backups', Date.now() + '-' + randomUUID() + '.plist'),
          old.bytes,
          false,
        )
        if (load) {
          await this.selected(q)
          await invoke('Unload')
        }
      }
      let committed = false
      try {
        if (old) await this.selected(q)
        if (next) await atomic(path, next.bytes, !!old, old ? old.stat.mode & 0o755 : 0o600)
        else await unlink(path)
        committed = true
        if (next && load) await invoke('Load')
      } catch (e: any) {
        try {
          if (committed) {
            const onDisk = await readFile(path)
            if (!next || !onDisk.equals(next.bytes))
              throw Error('Concurrent modification, refusing to overwrite newer data.')
            if (old) await atomic(path, old.bytes, true, old.stat.mode & 0o777)
            else await unlink(path)
          }
          if (old && load) await invoke('Load')
        } catch (r: any) {
          throw Error(e.message + ' · Recovery failed: ' + r.message + ' · Check Backups.')
        }
        throw Error(e.message + (committed ? ' · Changes rolled back.' : ''))
      }
      if (old) this.capture.reset(old.parsed.c)
      if (!old) action = q.duplicate ? 'Duplicate' : 'Create'
    } else {
      const { label, state, parsed } = await this.current(q)
      if (
        q.op === 'Load'
          ? state.loaded || state.disabled !== false
          : !['Enable', 'Disable'].includes(q.op) && !state.loaded
      )
        throw Error('Action unavailable. Refresh status.')
      await this.run(argsFor(q.op as Operation, gui, label, path))
      if (q.op === 'Load' || q.op === 'Unload') this.capture.reset(parsed.c)
    }
    try {
      await mkdir(this.data, { recursive: true, mode: 0o700 })
      const records = [
        { path, line: new Date().toISOString() + ' · ' + action },
        ...(await this.history()),
      ]
      await atomic(
        join(this.data, 'history.json'),
        Buffer.from(JSON.stringify(records.slice(0, 500))),
        true,
      )
      return 'Completed · ' + action
    } catch {
      return 'Completed, but action history could not be saved.'
    }
  }
}
