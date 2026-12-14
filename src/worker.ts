import type { OrcaWorkerApi } from 'orca/worker'
import { execFile } from 'node:child_process'
import { exec } from './launchctl.ts'
import { disposeMenu, showMenu, warmMenu } from './menu.ts'
import { Jobs, type Request } from './service.ts'

function copy(text: string) {
  return new Promise<string>((resolve, reject) => {
    const p = execFile(
      '/usr/bin/pbcopy',
      [],
      { timeout: 4000, env: { ...process.env, LANG: 'en_US.UTF-8' } },
      (err) => (err ? reject(err) : resolve('Copied')),
    )
    p.stdin!.on('error', () => {}).end(text)
  })
}
export default function activate(orca: OrcaWorkerApi) {
  const jobs = new Jobs()
  let pending = Promise.resolve<unknown>(null)
  let intent = ''
  for (const id of ['open', 'create', 'run', 'search', 'refresh'])
    orca.commands.register(id, async () => {
      intent = id
      try {
        await exec(
          '/Applications/Orca.app/Contents/Resources/bin/orca',
          ['plugin', 'open', 'avonar.launchd-jobs', '--environment', 'local'],
          { timeout: 7000 },
        )
        orca.panels.post('navigate', id)
        return 'Launchd Jobs'
      } catch {
        orca.panels.post('navigate', id)
        return 'Open Launchd Jobs in the right sidebar.'
      }
    })
  orca.panels.handle('menu', (labels, ctx) => showMenu(labels as string[], ctx.signal))
  orca.panels.handle('intent', () => {
    const value = intent
    intent = ''
    return value
  })
  orca.panels.handle('jobs', (input, ctx) => {
    const q = input as unknown as Request & { system: boolean; text: string }
    if (q.op === 'Events') return jobs.events(q, ctx.signal)
    async function handle() {
      if (process.platform !== 'darwin') throw Error('Requires macOS.')
      if (ctx.signal.aborted) throw Error('Request cancelled.')
      switch (q.op) {
        case 'List':
          warmMenu()
          return jobs.list(q.system)
        case 'Detail':
          return jobs.detail(q)
        case 'Logs':
          return jobs.resource(q)
        case 'Copy log':
          return copy(q.text)
        case 'Copy Label':
        case 'Copy command':
          return copy(await jobs.resource(q))
        case 'Reveal in Finder':
        case 'Open plist':
        case 'Open log': {
          const path = await jobs.resource(q)
          await exec(
            '/usr/bin/open',
            q.op === 'Reveal in Finder' ? ['-R', path] : ['-a', 'TextEdit', path],
            { timeout: 5000 },
          )
          return 'Opened'
        }
        default:
          return jobs.change(q)
      }
    }
    const result = pending.then(handle)
    pending = result.catch(() => null)
    return result
      .then((v) => JSON.parse(JSON.stringify(v)))
      .catch((e) => {
        throw Object.assign(Error(String(e.message).slice(0, 600)), { code: 'invalid_params' })
      })
  })
}

export function deactivate() {
  disposeMenu()
}
