import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
const sample = {
  name: 'Nightly',
  label: 'com.example.test',
  source: 'User agents',
  path: '/fake/test.plist',
  rev: 'test',
  command: '/bin/echo OK',
  schedule: 'Daily',
  domain: 'gui/501',
  status: 'Idle',
  disabled: false,
  loaded: true,
}
let changes: any[] = []
async function setup(choice = '', config = {}, schedule = 'Daily') {
  changes = []
  return mount(panel, {
    host: mockHost({
      requests: {
        intent: () => '',
        menu: (items: any) => {
          assert.ok(!items.includes('Edit schedule'))
          assert.ok(!choice || items.includes(choice))
          return choice
        },
        jobs: (q: any) => {
          if (q.op === 'List') return { jobs: [{ ...sample, schedule }], warnings: [] }
          if (q.op === 'Detail')
            return {
              config: { Label: sample.label, ProgramArguments: ['/bin/echo', 'OK'], ...config },
              history: [],
              canCapture: true,
              command: sample.command,
              xml: '<plist/>',
            }
          if (q.op === 'Events') return ['2026-01-01 10:00:00 · Service inactive']
          if (q.op === 'Logs') return 'output'
          changes.push(q)
          return 'Completed'
        },
      },
    }),
  })
}
test('opens details, edits without losing arguments and confirms', async () => {
  const v = await setup('Edit')
  try {
    await v.press({ text: 'Nightly' })
    assert.ok(v.find({ text: 'Plugin actions' }))
    await v.press({ label: 'More actions' })
    await v.type({ label: 'Name' }, 'New name', { replace: true })
    await v.press({ text: 'Review' })
    assert.equal(changes.length, 0)
    await v.press({ text: 'Confirm' })
    assert.equal(changes[0].patch.Comment, 'New name')
    assert.equal(changes[0].patch.ProgramArguments, undefined)
  } finally {
    await v.unmount()
  }
})
test('new shell job and weekly calendar', async () => {
  const v = await setup()
  try {
    await v.press({ text: 'New job' })
    await v.type({ label: 'Label' }, 'test.new')
    await v.toggle({ label: 'Shell command' })
    await v.type({ label: 'Command · passed to -c' }, 'echo hello')
    await v.select({ label: 'Schedule' }, 'Weekly')
    await v.press({ text: 'Review' })
    await v.press({ text: 'Confirm' })
    assert.deepEqual(changes[0].patch.ProgramArguments, ['/bin/zsh', '-c', 'echo hello'])
    assert.equal(changes[0].patch.StartCalendarInterval.Weekday, 1)
  } finally {
    await v.unmount()
  }
})
test('run requires confirmation and filters work', async () => {
  const v = await setup()
  try {
    await v.press({ label: 'Run now' })
    await v.press({ text: 'Cancel' })
    assert.equal(changes.length, 0)
    await v.press({ text: 'Filters' })
    await v.select({ label: 'Status' }, 'Failed')
    assert.equal(v.find({ text: 'Nightly' }), null)
  } finally {
    await v.unmount()
  }
})
test('tabs, raw XML and log stream selection', async () => {
  const v = await setup()
  try {
    await v.press({ text: 'Nightly' })
    await v.select({ label: 'Job details' }, 'Logs')
    await v.select({ label: 'Stream' }, 'stderr')
    await v.press({ text: 'Copy log' })
    assert.equal(changes[0].text, 'output')
    await v.select({ label: 'Job details' }, 'Raw plist')
    await v.press({ text: 'Edit XML' })
    await v.press({ text: 'Review' })
    await v.press({ text: 'Confirm' })
    assert.equal(changes[1].raw, '<plist/>')
  } finally {
    await v.unmount()
  }
})

test('job actions use a dropdown and destructive selections still require confirmation', async () => {
  const v = await setup('Delete')
  try {
    assert.equal(v.find({ text: 'Delete' }), null)
    await v.press({ label: 'More actions' })
    assert.ok(v.find({ text: 'Confirm action' }))
    await v.press({ text: 'Cancel' })
    await v.press({ label: 'More actions' })
    assert.ok(v.find({ text: 'Confirm action' }))
    assert.equal(changes.length, 0)
  } finally {
    await v.unmount()
  }
})

test('dismissing the native menu leaves the list ready for interaction', async () => {
  const v = await setup()
  try {
    await v.press({ label: 'More actions' })
    assert.equal(changes.length, 0)
    await v.press({ text: 'Nightly' })
    assert.ok(v.find({ text: 'Plugin actions' }))
  } finally {
    await v.unmount()
  }
})

test('quick edit starts with five minutes and submits only the changed interval', async () => {
  const v = await setup('', { StartInterval: 300 }, 'Every 5 min')
  try {
    await v.press({ text: 'Every 5 min' })
    assert.ok(v.find({ text: 'Edit schedule' }))
    assert.equal(v.find({ label: 'Executable' }), null)
    await v.press({ text: 'Review' })
    assert.ok(v.find({ text: 'Choose a different schedule before saving.' }))
    await v.type({ label: 'Every' }, '10', { replace: true })
    await v.press({ text: 'Review' })
    assert.equal(changes.length, 0)
    await v.press({ text: 'Confirm' })
    assert.deepEqual(changes[0].patch, { StartInterval: 600 })
  } finally {
    await v.unmount()
  }
})
test('interval to weekly via day and time pickers', async () => {
  const v = await setup('', { StartInterval: 300 }, 'Every 5 min')
  try {
    await v.press({ text: 'Every 5 min' })
    await v.select({ label: 'Schedule' }, 'Weekly')
    await v.select({ label: 'Day of week' }, '5')
    await v.select({ label: 'Hour' }, '17')
    await v.select({ label: 'Minute' }, '30')
    await v.press({ text: 'Review' })
    await v.press({ text: 'Confirm' })
    assert.deepEqual(changes[0].patch, {
      StartInterval: null,
      StartCalendarInterval: { Weekday: 5, Hour: 17, Minute: 30 },
    })
  } finally {
    await v.unmount()
  }
})
test('multiple calendar entries survive a mixed interval change', async () => {
  const v = await setup(
    '',
    {
      StartInterval: 300,
      RunAtLoad: true,
      StartCalendarInterval: [
        { Hour: 8, Minute: 5 },
        { Hour: 12, Minute: 15 },
      ],
    },
    'Mixed',
  )
  try {
    await v.press({ text: 'Mixed' })
    await v.select({ label: 'Unit' }, 'hours')
    await v.press({ text: 'Review' })
    await v.press({ text: 'Confirm' })
    assert.deepEqual(changes[0].patch, { StartInterval: 18000 })
  } finally {
    await v.unmount()
  }
})

test('journal is loaded on demand, logging needs confirmation', async () => {
  const v = await setup()
  try {
    await v.press({ text: 'Nightly' })
    await v.press({ text: 'Load history' })
    assert.ok(v.find({ text: '2026-01-01 10:00:00 · Service inactive' }))
    await v.select({ label: 'Job details' }, 'Logs')
    await v.toggle({ label: 'Save output to files' })
    assert.equal(changes.length, 0)
    await v.press({ text: 'Confirm' })
    assert.equal(changes[0].op, 'Enable logging')
  } finally {
    await v.unmount()
  }
})

test('copy command from the list targets the displayed job', async () => {
  const v = await setup()
  try {
    await v.press({ label: 'Copy command' })
    assert.equal(changes[0].op, 'Copy command')
    assert.equal(changes[0].path, sample.path)
    assert.equal(changes[0].rev, sample.rev)
  } finally {
    await v.unmount()
  }
})
