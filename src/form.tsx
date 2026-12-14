import {
  atom,
  read,
  set,
  Stack,
  Input,
  Textarea,
  Switch,
  Button,
  Text,
  Row,
  Callout,
  Heading,
  Collapsible,
} from 'orca'
import { type Detail, type Config, mask } from './model.ts'

import { Schedule, beginSchedule, schedulePatch } from './schedule.tsx'
export const options = (xs: readonly string[]) => xs.map((value) => ({ value, label: value }))
function initial(d?: Detail, duplicate = false, raw = false, scheduleOnly = false) {
  const c = d?.config
  const a = c?.ProgramArguments ?? []
  const executable = c?.Program || a[0] || ''
  const shell =
    ['/bin/zsh', '/bin/bash', '/bin/sh'].includes(executable) && a[1] === '-c' && a.length === 3
  return {
    c,
    duplicate,
    scheduleOnly,
    raw,
    xml: d?.xml ?? '',
    name: (c?.Comment ?? '') + (duplicate ? ' copy' : ''),
    label: (c?.Label ?? '') + (duplicate ? '.copy' : ''),
    executable,
    args: JSON.stringify(a.slice(1)),
    shell,
    script: shell ? a[2] : '',
    cwd: c?.WorkingDirectory ?? '',
    env: JSON.stringify(c?.EnvironmentVariables ?? {}, null, 2),
    keep: !!c?.KeepAlive,
    out: c?.StandardOutPath ?? '',
    err: c?.StandardErrorPath ?? '',
    load: !c || duplicate,
  }
}
const draft = atom(initial())
export function begin(d?: Detail, duplicate = false, raw = false, scheduleOnly = false) {
  beginSchedule(d?.config)
  set(draft, initial(d, duplicate, raw, scheduleOnly))
}
type Draft = ReturnType<typeof initial>
export function payload() {
  const f = read(draft),
    c = f.c,
    original = initial(c ? { config: c, xml: '', history: [], command: '' } : undefined, f.duplicate)
  const patch: Record<string, unknown> = { Label: f.label.trim() }
  if (f.raw) return { raw: f.xml, load: f.load }
  const changes = schedulePatch()
  if (f.scheduleOnly) {
    if (!Object.keys(changes).length) throw Error('Choose a different schedule before saving.')
    return { patch: changes, scheduleOnly: true }
  }
  Object.assign(patch, changes)
  for (const [k, v] of Object.entries({
    Comment: f.name,
    WorkingDirectory: f.cwd,
    StandardOutPath: f.out,
    StandardErrorPath: f.err,
  })) {
    if (v !== (c?.[k as keyof Config] ?? '')) patch[k] = v || null
  }
  if (f.env !== original.env) patch.EnvironmentVariables = JSON.parse(f.env || '{}')
  if (
    !c ||
    f.shell !== original.shell ||
    f.script !== original.script ||
    f.args !== original.args ||
    f.executable !== original.executable
  ) {
    const args = f.shell ? ['-c', f.script] : JSON.parse(f.args || '[]')
    if (!Array.isArray(args) || args.some((v) => typeof v !== 'string'))
      throw Error('Use a JSON array of strings for arguments.')
    if (!f.executable.startsWith('/') || (f.shell && !f.script.trim()))
      throw Error('Enter an absolute executable and a command.')
    if (c?.Program) patch.Program = f.executable
    const argv0 =
      c?.Program && c.ProgramArguments?.length && c.ProgramArguments[0] !== c.Program
        ? c.ProgramArguments[0]
        : f.executable
    patch.ProgramArguments = [argv0, ...args]
  }
  if (f.keep !== original.keep) patch.KeepAlive = f.keep
  return { patch, duplicate: f.duplicate, load: f.load }
}
export function Form({ cancel, save, busy }: { cancel: () => void; save: () => void; busy: boolean }) {
  const f = read(draft),
    edit = !!f.c && !f.duplicate
  const update = (k: keyof Draft, v: string | boolean) => set(draft, { ...read(draft), [k]: v })
  const input = (k: keyof Draft, label: string, placeholder = '', disabled = false) => (
    <Input
      label={label}
      value={String(f[k])}
      placeholder={placeholder}
      disabled={disabled}
      onChange={(v) => update(k, v)}
    />
  )
  const area = (k: keyof Draft, label: string, rows = 4) => (
    <Textarea label={label} rows={rows} value={String(f[k])} onChange={(v) => update(k, v)} />
  )
  const toggle = (k: keyof Draft, label: string) => (
    <Switch label={label} checked={!!f[k]} onChange={(v) => update(k, v)} />
  )
  const actions = (
    <Row wrap>
      <Button disabled={busy} onPress={cancel}>
        Cancel
      </Button>
      <Button disabled={busy} variant="solid" tone="accent" onPress={save}>
        Review
      </Button>
    </Row>
  )
  if (f.scheduleOnly)
    return (
      <Stack gap="sm">
        <Heading>Edit schedule</Heading>
        <Text muted>{f.label}</Text>
        <Schedule />
        {actions}
      </Stack>
    )
  return (
    <Stack gap="sm">
      <Heading>
        {f.raw ? 'Edit XML' : edit ? 'Edit job' : f.duplicate ? 'Duplicate job' : 'Create job'}
      </Heading>
      {!f.c && (
        <Switch
          label="Advanced XML"
          checked={f.raw}
          onChange={(v) =>
            set(draft, {
              ...f,
              raw: v,
              xml:
                f.xml ||
                '<plist version="1.0">\n<dict>\n  <key>Label</key><string>com.example.job</string>\n  <key>ProgramArguments</key>\n  <array><string>/bin/echo</string><string>Hello</string></array>\n</dict>\n</plist>',
            })
          }
        />
      )}
      {f.raw ? (
        <Stack>
          {f.c ? (
            <Callout>Leave masked values unchanged to retain them. Label is fixed.</Callout>
          ) : (
            <Callout>Only the XML below will be saved. New values are visible while typing.</Callout>
          )}
          {!f.c && toggle('load', 'Load after saving')}
          {area('xml', 'XML plist', 20)}
        </Stack>
      ) : (
        <Stack gap="sm">
          {input('name', 'Name', 'Optional · stored as Comment')}
          {input('label', 'Label', 'com.example.backup', edit)}
          <Switch
            label="Shell command"
            checked={f.shell}
            onChange={(v) => set(draft, { ...f, shell: v, executable: v ? '/bin/zsh' : f.executable })}
          />
          {input('executable', f.shell ? 'Shell' : 'Executable', '/usr/bin/python3')}
          {f.shell
            ? area('script', 'Command · passed to -c')
            : area('args', 'Arguments · JSON string array', 3)}
          {input('cwd', 'Working directory', '/Users/…')}
          <Schedule keep={f.keep} />
          {typeof f.c?.KeepAlive === 'object' ? (
            <Text>Conditional KeepAlive · edit in XML</Text>
          ) : (
            toggle('keep', 'Keep alive')
          )}
          <Collapsible title="Environment and logs" defaultOpen={!!f.duplicate}>
            <Text muted>
              Leave {mask} unchanged to retain values. New values are visible while typing.
            </Text>
            {area('env', 'Environment variables · JSON object', 5)}
            {input('out', 'Standard output path')}
            {input('err', 'Standard error path')}
          </Collapsible>
          {!edit && toggle('load', 'Load after saving')}
          {f.duplicate && (
            <Callout tone="warning">
              Copies all keys, including secrets, log paths and event triggers. Check for conflicts.
            </Callout>
          )}
        </Stack>
      )}
      {actions}
    </Stack>
  )
}
