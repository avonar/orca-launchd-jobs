import { exec } from './launchctl.ts'

export function events(text: string, domain: string, label: string) {
  const rows: string[] = []
  for (const line of text.split('\n')) {
    if (!line) continue
    let row
    try {
      row = JSON.parse(line)
    } catch {
      continue
    }
    const { subsystem, timestamp, eventMessage: message } = row
    if (typeof timestamp !== 'string' || typeof message !== 'string') continue
    const scope = typeof subsystem === 'string' ? subsystem.split(' ')[0] : ''
    if (scope !== domain && !scope.startsWith(domain + '/')) continue
    const event =
      message === 'service inactive: ' + label
        ? 'Service inactive'
        : message === 'service active: ' + label
          ? 'Service active'
          : null
    if (event) rows.push(timestamp.slice(0, 19) + ' · ' + event)
  }
  return rows.reverse().slice(0, 50)
}
export async function journal(domain: string, label: string, signal: AbortSignal) {
  const literal = JSON.stringify
  const predicate =
    'processID == 1 AND subsystem BEGINSWITH ' +
    literal(domain) +
    ' AND (eventMessage == ' +
    literal('service inactive: ' + label) +
    ' OR eventMessage == ' +
    literal('service active: ' + label) +
    ')'
  try {
    const { stdout } = await exec(
      '/usr/bin/log',
      ['show', '--last', '2h', '--style', 'ndjson', '--predicate', predicate],
      { signal, timeout: 50000, maxBuffer: 4194304 },
    )
    return events(stdout, domain, label)
  } catch {
    throw Error('Could not read the macOS journal. Check access or retry later.')
  }
}
