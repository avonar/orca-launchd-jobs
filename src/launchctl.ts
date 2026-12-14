import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { State, Operation } from './model.ts'
export const exec = promisify(execFile)
export const gui = 'gui/' + process.getuid!()
export const ctl = async (args: string[]) =>
  (
    await exec('/bin/launchctl', args, {
      timeout: args[0] === 'kickstart' ? 20000 : 6000,
      maxBuffer: 4194304,
    })
  ).stdout
export function argsFor(op: Operation, domain: string, label: string, path: string) {
  if (domain !== gui) throw Error('Only the current login session is writable.')
  const target = domain + '/' + label
  switch (op) {
    case 'Run now':
      return ['kickstart', target]
    case 'Restart':
      return ['kickstart', '-k', target]
    case 'Stop':
      return ['kill', 'SIGTERM', target]
    case 'Load':
      return ['bootstrap', domain, path]
    case 'Unload':
      return ['bootout', target]
    case 'Enable':
    case 'Disable':
      return [op.toLowerCase(), target]
    default:
      throw Error('Unknown action')
  }
}
export function overrides(s: string) {
  return new Map(
    [...s.matchAll(/^\s*"(.+)"\s*=>\s*(disabled|enabled|true|false)/gm)].map(([, label, v]) => [
      label,
      v === 'disabled' || v === 'true',
    ]),
  )
}
export function parseState(s: string, disabled: boolean | null): State {
  const value = (key: string) => s.match(new RegExp('^\\t' + key + ' = (.+)$', 'm'))?.[1]?.trim()
  const number = (k: string) => {
    const v = value(k)
    return v && /^-?\d+$/.test(v) ? Number(v) : undefined
  }
  const pid = number('pid'),
    exit = number('last exit code'),
    state = value('state'),
    signal = value('last terminating signal')
  return {
    loaded: true,
    disabled,
    pid,
    exit,
    signal,
    runs: number('runs'),
    reason: [state, signal].filter(Boolean).join(' · '),
    status:
      pid || state === 'running'
        ? 'Running'
        : disabled
          ? 'Disabled'
          : exit || signal
            ? 'Failed'
            : state
              ? 'Idle'
              : 'Unknown',
  }
}
export async function inspect(
  domain: string,
  label: string,
  path: string,
  disabled: boolean | null,
  run = ctl,
) {
  try {
    const s = await run(['print', domain + '/' + label])
    const actual = s.match(/^\tpath = (.+)$/m)?.[1]
    if (actual !== path)
      return {
        status: 'Unknown',
        loaded: null,
        disabled,
        reason: 'Registered path differs or is unavailable. Controls locked.',
      } satisfies State
    return parseState(s, disabled)
  } catch (e: any) {
    if (e.code === 113 && /Could not find service/.test(e.stderr))
      return { loaded: false, disabled, status: disabled ? 'Disabled' : 'Not loaded' } satisfies State
    return {
      loaded: null,
      disabled,
      status: 'Unknown',
      reason: 'launchctl print failed (' + e.code + ')',
    } satisfies State
  }
}
