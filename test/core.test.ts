import { events } from '../src/journal.ts'
import { Capture } from '../src/capture.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, realpath, rm, writeFile, readFile, readdir, symlink } from 'node:fs/promises'
import { runsPerDay } from '../src/frequency.ts'
import { compareSchedule, type Config, describe, nextCalendar, command, mask } from '../src/model.ts'
import { inspect, overrides, parseState, gui, argsFor } from '../src/launchctl.ts'
import { plutil, parse, prepare, redact } from '../src/plist.ts'
import { Jobs, tail } from '../src/service.ts'
const xml =
  '<plist version="1.0"><dict><key>Label</key><string>test.x</string><key>Program</key><string>/bin/echo</string><key>EnvironmentVariables</key><dict><key>KEY</key><string>private123</string></dict><key>Extra</key><array><date>2025-01-02T00:00:00Z</date><data>AQID</data><integer>9007199254740993</integer></array></dict></plist>'
for (const format of ['xml1', 'binary1'] as const)
  test(format + ' preserves types, unknown fields and masked environment', async () => {
    const base = await parse(await plutil(xml, format)),
      d = redact(base)
    assert(!JSON.stringify(d).includes('private123'))
    assert.equal(d.config.EnvironmentVariables!.KEY, mask)
    for (const saved of [
      await prepare(base, { Comment: 'Updated', StartInterval: 60 }),
      await prepare(base, {}, d.xml.replace('/bin/echo', '/bin/true')),
    ]) {
      const r = await parse(saved.bytes)
      assert.equal(r.binary, format === 'binary1')
      assert.match(r.xml, /9007199254740993/)
      assert.match(r.xml, /<date>2025/)
      assert.match(r.xml, /AQID/)
      assert.equal(r.c.EnvironmentVariables!.KEY, 'private123')
    }
  })
test('new job, unset field, duplicate and reject unsafe edits', async () => {
  const patch = { Label: 'test.a', ProgramArguments: ['/bin/echo', 'hi'], StartInterval: 10 }
  const result = await prepare(undefined, patch)
  const base = await parse(result.bytes)
  assert.equal(base.c.StartInterval, 10)
  assert.equal((await prepare(base, { StartInterval: null })).c.StartInterval, undefined)
  assert.equal((await prepare(base, { Label: 'test.b' }, undefined, true)).c.Label, 'test.b')
  await assert.rejects(prepare(base, { Label: 'test.b' }))
  await assert.rejects(prepare(base, { StartCalendarInterval: { Minute: 60 } }))
  await assert.rejects(prepare(undefined, { ...patch, Label: '../attack' }))
  await assert.rejects(prepare(base, {}, '<plist>broken'))
  await assert.rejects(parse('invalid input'))
})
test('multiple wall times, wildcards, leap day, Sunday, Day OR Weekday', () => {
  const now = new Date(2026, 0, 3, 23, 59)
  const next = (v: any) => nextCalendar({ Label: 'x', StartCalendarInterval: v }, now)
  assert.equal(
    next([
      { Hour: 12, Minute: 5 },
      { Weekday: 7, Day: 8, Minute: 0 },
    ]),
    +new Date(2026, 0, 4),
  )
  assert.equal(next({ Month: 2, Day: 29, Hour: 9, Minute: 30 }), +new Date(2028, 1, 29, 9, 30))
  assert.equal(nextCalendar({ Label: 'x', StartInterval: 60 }), undefined)
  assert.match(describe({ Label: 'x', StartInterval: 3600, RunAtLoad: true }), /1 h.*login/)
  assert.equal(
    command({ Label: 'x', ProgramArguments: ['/bin/echo', 'two words'] }),
    "/bin/echo 'two words'",
  )
})
test('launchctl states and domain path conflict', async () => {
  const line = '\tstate = not running\n'
  assert.equal(parseState(line + '\tlast exit code = 1', false).status, 'Failed')
  assert.equal(parseState(line + '\tpid = 25', true).status, 'Running')
  assert.equal(parseState(line, true).status, 'Disabled')
  assert.equal(parseState(line, false).status, 'Idle')
  assert.equal(parseState('', false).status, 'Unknown')
  assert.equal(overrides('  "test" => disabled').get('test'), true)
  assert.equal((await inspect(gui, 'x', 'a', false, async () => line + '\tpath = b')).loaded, null)
  assert.equal(
    (
      await inspect(gui, 'x', 'a', false, async () => {
        throw { code: 113, stderr: 'Could not find service' }
      })
    ).status,
    'Not loaded',
  )
})
test('management verbs target only own GUI session', () => {
  const t = gui + '/x'
  for (const [op, args] of Object.entries({
    'Run now': ['kickstart', t],
    Restart: ['kickstart', '-k', t],
    Stop: ['kill', 'SIGTERM', t],
    Enable: ['enable', t],
    Disable: ['disable', t],
    Load: ['bootstrap', gui, 'a'],
    Unload: ['bootout', t],
  }))
    assert.deepEqual(argsFor(op as any, gui, 'x', 'a'), args)
  assert.throws(() => argsFor('Unload', 'system', 'x', 'a'))
})
test('failed reload restores file and registration, refuses system, links and stale revisions', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'jobs-unit-')))
  const path = join(root, 'x.plist')
  let loads = 0
  const jobs = new Jobs([root, '/Library/LaunchAgents'], root, async (args) => {
    if (args[0] === 'bootstrap' && ++loads === 1) throw Error('simulated failure')
    return '\tpath = ' + path + '\n\tstate = waiting'
  })
  try {
    await writeFile(path, xml)
    const job = (await jobs.list()).jobs[0]
    await assert.rejects(jobs.change({ ...job, op: 'Save', patch: { Comment: 'new' } }), /rolled back/)
    assert.equal(loads, 2)
    assert.equal(await readFile(path, 'utf8'), xml)
    assert.equal((await readdir(join(root, 'Backups'))).length, 1)
    await assert.rejects(
      jobs.change({ ...job, op: 'Delete', path: '/Library/LaunchAgents/fake.plist' }),
      /read-only/,
    )
    await assert.rejects(jobs.change({ ...job, op: 'Unload', rev: 'old' }), /changed/)
    await symlink(path, join(root, 'fake.plist'))
    await assert.rejects(tail(join(root, 'fake.plist')))
    await writeFile(path, 'a'.repeat(20000))
    assert.equal((await tail(path)).split('\n')[1].length, 16384)
  } finally {
    await rm(root, { recursive: true })
  }
})

test('frequency sort places timed jobs between manual and login, with unreadable files last', async () => {
  const job = (name: string, trigger: Partial<Config>) => {
    const config = { Label: name, ...trigger }
    return { name, schedule: describe(config), frequency: runsPerDay(config) }
  }
  const time = { Hour: 9, Minute: 0 }
  const rows = [
    { name: 'invalid', schedule: '', frequency: 0, warning: 'Missing Label' },
    job('login', { RunAtLoad: true }),
    job('five minutes', { StartInterval: 300 }),
    job('daily', { StartCalendarInterval: time }),
    job('manual', {}),
    job('monthly', { StartCalendarInterval: { ...time, Day: 1 } }),
    job('hourly', { StartCalendarInterval: { Minute: 5 } }),
    job('weekly', { StartCalendarInterval: { ...time, Weekday: 1 } }),
    job('twice daily', { StartCalendarInterval: [time, time, { ...time, Hour: 18 }], RunAtLoad: true }),
  ]
  assert.deepEqual(
    rows.sort(compareSchedule).map((x) => x.name),
    [
      'manual',
      'monthly',
      'weekly',
      'daily',
      'twice daily',
      'hourly',
      'five minutes',
      'login',
      'invalid',
    ],
  )
  assert.ok(Math.abs(rows[4].frequency - 2) < 1e-10)
  await assert.rejects(parse('<plist version="1.0"><dict/></plist>'), /Empty plist · missing Label/)
})

test('journal matches exact label and domain and only reports recorded events', () => {
  const line = (subsystem: string, label: string) =>
    JSON.stringify({
      subsystem,
      timestamp: '2026-01-01 12:00:00.500',
      eventMessage: 'service inactive: ' + label,
    })
  assert.deepEqual(
    events(
      [
        line('gui/501 [123]', 'test'),
        line('gui/5010', 'test'),
        line('system', 'test'),
        line('gui/501', 'test2'),
      ].join('\n'),
      'gui/501',
      'test',
    ),
    ['2026-01-01 12:00:00 · Service inactive'],
  )
})
test('capture keeps existing logs, rejects missed runs and restores missing destination', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'capture-')))
  try {
    const cap = new Capture(root)
    const c = { Label: 'job', StandardOutPath: '/custom' }
    const patch = await cap.patch('job', c, true)
    assert.equal(patch.StandardOutPath, undefined)
    const file = patch.StandardErrorPath!
    const next = { ...c, StandardErrorPath: file }
    const state = { status: 'Idle' as const, loaded: true, disabled: false }
    await cap.observe('job', next, 'rev', { ...state, runs: 0 })
    await writeFile(file, 'two runs')
    await cap.observe('job', next, 'rev', { ...state, runs: 2 })
    assert.throws(() => cap.mark(file, 'rev'))
    assert.deepEqual(await cap.patch('job', next, false), { StandardErrorPath: null })
  } finally {
    await rm(root, { recursive: true })
  }
})
