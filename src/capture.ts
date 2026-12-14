import { createHash, randomUUID } from 'node:crypto'
import { dirname, basename, join } from 'node:path'
import { mkdir, realpath, lstat, open } from 'node:fs/promises'
import type { Config, State } from './model.ts'

const keys = ['StandardOutPath', 'StandardErrorPath'] as const
type Key = (typeof keys)[number]
type Mark = {
  rev: string
  runs: number
  ino: number
  dev: number
  size: number
  mtime: number
  start?: number
}
export function discarded(path?: string) {
  return !path || path === '/dev/null'
}

// Use a fresh directory on every opt-in. The suffix records the previous
// destination so disabling capture can restore it even after a restart.
export class Capture {
  private marks = new Map<string, Mark>()
  constructor(private data: string) {}
  private root(path: string) {
    return join(this.data, 'Logs', createHash('sha256').update(path).digest('hex').slice(0, 24))
  }
  private owned(path: string, key: Key, file?: string) {
    return (
      !!file &&
      dirname(dirname(file)) === this.root(path) &&
      /^[a-f0-9-]{36}$/.test(basename(dirname(file))) &&
      [key + '.null.log', key + '.unset.log'].includes(basename(file))
    )
  }
  status(path: string, c: Config) {
    const capturedStreams = keys
      .filter((k) => this.owned(path, k, c[k]))
      .map((k) => (k === 'StandardOutPath' ? 'stdout' : 'stderr'))
    const managed = capturedStreams.length > 0
    return { managed, capturedStreams, canCapture: managed || keys.some((k) => discarded(c[k])) }
  }
  async patch(path: string, c: Config, enable: boolean) {
    const changes: Record<string, string | null> = {}
    const dir = join(this.root(path), randomUUID())
    for (const k of keys) {
      const file = c[k]
      if (enable && discarded(file)) {
        await mkdir(dir, { recursive: true, mode: 0o700 })
        if ((await realpath(dir)) !== dir) throw Error('Unsafe log directory.')
        const dest = join(dir, k + (file ? '.null.log' : '.unset.log'))
        await (await open(dest, 'wx', 0o600)).close()
        changes[k] = dest
      } else if (!enable && this.owned(path, k, file)) {
        changes[k] = file!.endsWith('.null.log') ? '/dev/null' : null
      }
    }
    if (!Object.keys(changes).length) throw Error('Log configuration changed. Refresh first.')
    return changes
  }
  // An idle-to-idle increment by exactly one identifies a single completed run.
  // Never split a shared file, a rotated file or a gap spanning multiple runs.
  async observe(path: string, c: Config, rev: string, state: State) {
    for (const k of keys) {
      const file = c[k]
      if (!file || !this.owned(path, k, file)) continue
      const old = this.marks.get(file)
      const runs = state.runs
      if (!state.loaded || runs == null || runs < (old?.runs ?? 0) || old?.rev !== rev)
        this.marks.delete(file)
      if (!state.loaded || runs == null || state.pid || state.status === 'Running') continue
      const s = await lstat(file).catch(() => null)
      if (!s?.isFile() || s.nlink !== 1) {
        this.marks.delete(file)
        continue
      }
      const prev = this.marks.get(file)
      const mark: Mark = { rev, runs, ino: s.ino, dev: s.dev, size: s.size, mtime: s.mtimeMs }
      if (prev && prev.ino === s.ino && prev.dev === s.dev && s.size >= prev.size) {
        if (runs === prev.runs + 1) mark.start = prev.size
        else if (runs === prev.runs && s.size === prev.size && s.mtimeMs === prev.mtime)
          mark.start = prev.start
      }
      this.marks.set(file, mark)
    }
  }
  mark(file: string, rev: string) {
    const mark = this.marks.get(file)
    if (mark?.rev !== rev || mark.start == null)
      throw Error(
        'Last run unavailable. Keep the panel open across one complete run, or select File tail.',
      )
    return mark
  }
  reset(c: Config) {
    for (const k of keys) if (c[k]) this.marks.delete(c[k]!)
  }
}
