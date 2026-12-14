import { DOMParser, XMLSerializer, type Element } from '@xmldom/xmldom'
import { execFile } from 'node:child_process'
import { mask, calendars, type Config } from './model.ts'

export function plutil(input: Buffer | string, format: 'xml1' | 'binary1' | 'lint' = 'xml1') {
  return new Promise<Buffer>((resolve, reject) => {
    const child = execFile(
      '/usr/bin/plutil',
      format === 'lint' ? ['-lint', '--', '-'] : ['-convert', format, '-o', '-', '--', '-'],
      { encoding: 'buffer', timeout: 5000, maxBuffer: 16 * 1024 * 1024 },
      (err, out) =>
        err
          ? reject(Error('plutil rejected the property list. Check XML and value types.'))
          : resolve(out),
    )
    child.stdin!.on('error', () => {}).end(input)
  })
}
function root(xml: string) {
  const dict = new DOMParser().parseFromString(xml, 'application/xml').documentElement!.children.item(0)
  if (dict?.tagName !== 'dict') throw Error('Expected a plist dictionary.')
  return dict
}
function entries(dict: Element) {
  const nodes = Array.from(dict.children)
  const result = new Map<string, [Element, Element]>()
  for (let i = 0; i < nodes.length; i += 2)
    result.set(nodes[i].textContent || '', [nodes[i], nodes[i + 1]])
  return result
}
function decode(node: Element): any {
  switch (node.tagName) {
    case 'dict':
      return Object.fromEntries([...entries(node)].map(([key, [, v]]) => [key, decode(v)]))
    case 'array':
      return Array.from(node.children, decode)
    case 'integer':
    case 'real':
      return Number(node.textContent)
    case 'true':
    case 'false':
      return node.tagName === 'true'
    default:
      return node.textContent ?? ''
  }
}
export function checkLabel(label: string) {
  if (typeof label !== 'string' || !label.trim() || /[\/\x00-\x1f]/.test(label))
    throw Error('Invalid launchd label.')
}
export async function parse(input: Buffer | string) {
  const xml = (await plutil(input)).toString()
  const dict = root(xml)
  const c = decode(dict) as Config
  if (!Object.keys(c).length) throw Error('Empty plist · missing Label')
  if (!Object.hasOwn(c, 'Label')) throw Error('Missing Label in plist')
  checkLabel(c.Label)
  return { c, xml, binary: Buffer.isBuffer(input) && input.subarray(0, 8).toString() === 'bplist00' }
}
type Parsed = Awaited<ReturnType<typeof parse>>
const fields = [
  'Label',
  'Comment',
  'Program',
  'ProgramArguments',
  'WorkingDirectory',
  'EnvironmentVariables',
  'StartInterval',
  'StartCalendarInterval',
  'KeepAlive',
  'RunAtLoad',
  'StandardOutPath',
  'StandardErrorPath',
]
export function redact({ xml, c }: Parsed) {
  const dict = root(xml)
  const config = Object.fromEntries(Object.entries(c).filter(([k]) => fields.includes(k))) as Config
  for (const key of ['EnvironmentVariables', 'UserEnvironmentVariables']) {
    const env = entries(dict).get(key)?.[1]
    if (env) {
      if (env.tagName !== 'dict') throw Error('Invalid environment dictionary.')
      const masked = Object.fromEntries(
        [...entries(env)].map(([k, [, v]]) => {
          v.textContent = mask
          return [k, mask]
        }),
      )
      if (key === 'EnvironmentVariables') config.EnvironmentVariables = masked
    }
  }
  return { xml: new XMLSerializer().serializeToString(dict.ownerDocument!), config }
}
export function validateSchedule(c: Config) {
  if (
    c.StartInterval != null &&
    (!Number.isSafeInteger(c.StartInterval) || c.StartInterval < 1 || c.StartInterval > 2147483647)
  )
    throw Error('Invalid interval.')
  const ranges: Record<string, number[]> = {
    Hour: [0, 23],
    Minute: [0, 59],
    Day: [1, 31],
    Month: [1, 12],
    Weekday: [0, 7],
  }
  if (c.StartCalendarInterval != null && !calendars(c).length)
    throw Error('Provide at least one calendar.')
  for (const x of calendars(c)) {
    if (!x || typeof x !== 'object' || Array.isArray(x)) throw Error('Expected a calendar dictionary.')
    for (const [k, v] of Object.entries(x)) {
      const range = ranges[k]
      if (!Object.hasOwn(ranges, k) || !Number.isInteger(v) || v < range[0] || v > range[1])
        throw Error('Invalid calendar field: ' + k)
    }
  }
}
function validate(c: Config) {
  if (!c.Program && !c.ProgramArguments?.[0] && !('BundleProgram' in c))
    throw Error('Enter an executable.')
  if (
    c.ProgramArguments &&
    (!Array.isArray(c.ProgramArguments) || c.ProgramArguments.some((v) => typeof v !== 'string'))
  )
    throw Error('Arguments must be an array of strings.')
  for (const p of [c.Program, c.WorkingDirectory, c.StandardOutPath, c.StandardErrorPath])
    if (p != null && (typeof p !== 'string' || !p.startsWith('/'))) throw Error('Use absolute paths.')
  validateSchedule(c)
  for (const flag of [c.RunAtLoad, c.Disabled])
    if (flag != null && typeof flag !== 'boolean')
      throw Error('Use booleans for RunAtLoad and Disabled.')
  if (
    c.KeepAlive != null &&
    typeof c.KeepAlive !== 'boolean' &&
    (typeof c.KeepAlive !== 'object' || Array.isArray(c.KeepAlive))
  )
    throw Error('KeepAlive must be a boolean or dictionary.')
  if (c.EnvironmentVariables != null) {
    if (typeof c.EnvironmentVariables !== 'object' || Array.isArray(c.EnvironmentVariables))
      throw Error('Expected an environment dictionary.')
    for (const [k, v] of Object.entries(c.EnvironmentVariables))
      if (!k || k.includes('=') || typeof v !== 'string' || v === mask)
        throw Error('Invalid environment entry or unresolved mask.')
  }
}
export async function prepare(
  base: Parsed | undefined,
  patch: Record<string, unknown>,
  raw?: string,
  duplicate = false,
) {
  if (raw !== undefined && !/^\s*<(\?xml|plist|!DOCTYPE)/.test(raw)) throw Error('Enter an XML plist.')
  const dict = root(
    raw !== undefined
      ? (await plutil(raw)).toString()
      : (base?.xml ?? '<plist version="1.0"><dict/></plist>'),
  )
  const original = entries(dict)
  if (raw === undefined) {
    // JSON null removes a key. Give plutil a temporary boolean because plist has no null.
    const changes = root(
      (
        await plutil(
          JSON.stringify(Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v ?? false]))),
        )
      ).toString(),
    )
    for (const [key, [k, v]] of entries(changes)) {
      if (!fields.includes(key)) throw Error('Unsupported form field.')
      for (const n of original.get(key) ?? []) dict.removeChild(n)
      if (patch[key] !== null)
        for (const n of [k, v]) dict.appendChild(dict.ownerDocument!.importNode(n, true))
    }
  }
  for (const key of ['EnvironmentVariables', 'UserEnvironmentVariables']) {
    const env = entries(dict).get(key)?.[1]
    const values = (base?.c as Record<string, Record<string, string>> | undefined)?.[key]
    if (env)
      for (const [k, [, v]] of entries(env)) {
        if (v.textContent === mask) {
          if (!values || !Object.hasOwn(values, k))
            throw Error('Masked value has no matching original key.')
          v.textContent = values[k]
        }
      }
  }
  const c = decode(dict) as Config
  for (const [key, [, node]] of entries(dict)) {
    if (
      ['Label', 'Program', 'WorkingDirectory', 'StandardOutPath', 'StandardErrorPath'].includes(key) &&
      node.tagName !== 'string'
    )
      throw Error(key + ' must be a string.')
    if (
      key === 'ProgramArguments' &&
      (node.tagName !== 'array' || Array.from(node.children).some((n) => n.tagName !== 'string'))
    )
      throw Error('Expected string arguments.')
    if (
      key === 'EnvironmentVariables' &&
      (node.tagName !== 'dict' || [...entries(node).values()].some(([, v]) => v.tagName !== 'string'))
    )
      throw Error('Expected string environment variables.')
  }
  checkLabel(c.Label)
  if (base && !duplicate && base.c.Label !== c.Label)
    throw Error('Label is immutable. Use Duplicate to create a new identity.')
  if (
    (!base || duplicate) &&
    (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/.test(c.Label) || c.Label.startsWith('com.apple.'))
  )
    throw Error('Use a unique non-Apple label with letters, digits, dots, hyphens or underscores.')
  validate(c)
  const bytes = await plutil(
    new XMLSerializer().serializeToString(dict.ownerDocument!),
    base?.binary ? 'binary1' : 'xml1',
  )
  await plutil(bytes, 'lint')
  return { bytes, c }
}
