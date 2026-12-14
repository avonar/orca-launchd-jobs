import { execFile } from 'node:child_process'

// The components SDK exposes no popup anchor. AppKit accepts screen coordinates.
const popup = `
ObjC.import('AppKit')
function run() {
  const app = $.NSApplication.sharedApplication
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory)
  let choice = ''
  ObjC.registerSubclass({
    name: 'LaunchdMenuHandler',
    methods: {
      'choose:': {
        types: ['void', ['id']],
        implementation: function(sender) { choice = ObjC.unwrap(sender.title) }
      }
    }
  })
  const handler = $.LaunchdMenuHandler.alloc.init
  const menu = $.NSMenu.alloc.initWithTitle('Launchd Jobs')
  const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
  if (!input.length) return ''
  const point = $.NSEvent.mouseLocation
  const labels = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(input, $.NSUTF8StringEncoding)))
  for (const label of labels) {
    if (['Edit', 'View logs', 'Open plist', 'Delete'].includes(label) && menu.numberOfItems > 0)
      menu.addItem($.NSMenuItem.separatorItem)
    const item = menu.addItemWithTitleActionKeyEquivalent(label, 'choose:', '')
    item.setTarget(handler)
  }
  menu.popUpMenuPositioningItemAtLocationInView($(), point, $())
  return choice
}
`
// One prepared process per worker. Closing stdin without a payload dismisses
// the standby process without showing anything, including on worker exit.
function prepare() {
  let child!: ReturnType<typeof execFile>
  const result = new Promise<string>((resolve, reject) => {
    child = execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', popup], (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout.trim())
    })
    child.stdin!.on('error', reject)
  })
  const instance = { child, result }
  const clear = () => {
    if (standby === instance) standby = undefined
  }
  result.then(clear, clear)
  return instance
}

let standby: ReturnType<typeof prepare> | undefined
let idleTimer: ReturnType<typeof setTimeout> | undefined

export function disposeMenu() {
  clearTimeout(idleTimer)
  standby?.child.stdin?.end()
  standby = undefined
}

export function warmMenu() {
  if (process.platform !== 'darwin') return
  standby ??= prepare()
  clearTimeout(idleTimer)
  idleTimer = setTimeout(disposeMenu, 60000)
  idleTimer.unref()
}

export async function showMenu(labels: string[], signal: AbortSignal) {
  if (
    !Array.isArray(labels) ||
    !labels.length ||
    labels.length > 20 ||
    labels.some((label) => typeof label !== 'string' || !/^[A-Za-z ]{1,40}$/.test(label))
  )
    throw Error('Invalid menu entries.')
  signal.throwIfAborted()
  const { child, result } = standby ?? prepare()
  standby = undefined
  clearTimeout(idleTimer)
  const cancel = () => {
    child.kill()
  }
  signal.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(cancel, 118000)
  try {
    child.stdin!.end(JSON.stringify(labels))
    return await result
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
    if (!signal.aborted) warmMenu()
  }
}
