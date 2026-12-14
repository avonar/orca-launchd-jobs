import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, realpath, readFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { Jobs } from '../src/service.ts'
import { ctl, gui } from '../src/launchctl.ts'
import { parse } from '../src/plist.ts'
const dir = await realpath(await mkdtemp(join(tmpdir(), 'launchd-jobs-')))
const label = 'avonar.launchd-jobs.test.' + randomUUID(),
  path = join(dir, label + '.plist'),
  log = join(dir, 'output')
const jobs = new Jobs([dir], join(dir, 'data'))
const find = async () => {
  const j = (await jobs.list()).jobs.find((x) => x.label === label)
  assert(j)
  return j
}
try {
  await jobs.change({
    path: '',
    rev: '',
    op: 'Save',
    patch: {
      Label: label,
      ProgramArguments: ['/bin/echo', label],
      StandardOutPath: log,
      StartInterval: 300,
    },
    load: true,
  })
  let job = await find()
  assert.equal(job.loaded, true, job.reason)
  await jobs.change({ ...job, op: 'Run now' })
  for (let i = 0; i < 60; i++) {
    if ((await readFile(log, 'utf8').catch(() => '')).trim() === label) break
    await delay(100)
  }
  assert.equal((await readFile(log, 'utf8')).trim(), label)
  assert.equal(job.schedule, 'Every 5 min')
  await jobs.change({ ...job, op: 'Save', patch: { StartInterval: 600 } })
  job = await find()
  assert.equal(job.schedule, 'Every 10 min')
  const edited = await parse(await readFile(path))
  assert.deepEqual(edited.c.ProgramArguments, ['/bin/echo', label])
  assert.equal(edited.c.StandardOutPath, log)
  assert.equal(job.loaded, true)
  await jobs.change({ ...job, op: 'Save', patch: { Comment: 'Edited' } })
  job = await find()
  assert.equal(job.name, 'Edited')
  assert.equal(job.loaded, true, job.reason)
  await jobs.change({ ...job, op: 'Save', patch: { StandardOutPath: '/dev/null' } })
  job = await find()
  await jobs.change({ ...job, op: 'Enable logging' })
  job = await find()
  const capture = await jobs.detail({ ...job, op: 'Detail' })
  assert.equal(capture.managed, true)
  for (let n = 1; n <= 2; n++) {
    await jobs.change({ ...job, op: 'Run now' })
    for (let i = 0; i < 140; i++) {
      await delay(100)
      job = await find()
      if (job.runs === n && job.exit === 0 && !job.pid) break
    }
    assert.equal(job.runs, n)
    assert.equal(
      await jobs.resource({ ...job, op: 'Logs', stream: 'stdout', lastOnly: true }),
      label + '\n',
    )
    assert.equal(await jobs.resource({ ...job, op: 'Logs', stream: 'stdout' }), (label + '\n').repeat(n))
  }
  await jobs.change({ ...job, op: 'Disable logging' })
  job = await find()
  const restored = await jobs.detail({ ...job, op: 'Detail' })
  assert.equal(restored.config.StandardOutPath, '/dev/null')
  assert.equal(restored.config.StandardErrorPath, undefined)
  console.log('Verified two runs, separate last output, full tail and restored destinations.')
  await jobs.change({ ...job, op: 'Unload' })
  assert.equal((await find()).loaded, false)
  await jobs.change({ ...job, op: 'Load' })
  await jobs.change({ ...job, op: 'Delete' })
  await assert.rejects(access(path))
  console.log(
    'Created, bootstrapped, ran echo, read output, edited, reloaded, unloaded, loaded and deleted.',
  )
} finally {
  const target = gui + '/' + label
  const registered = async () => {
    try {
      return await ctl(['print', target])
    } catch (e: any) {
      if (e.code === 113) return ''
      throw e
    }
  }
  if ((await registered()).includes('path = ' + path + '\n')) await ctl(['bootout', target])
  assert.equal(await registered(), '')
  await rm(dir, { recursive: true })
  console.log('Temporary service and files removed.')
}
