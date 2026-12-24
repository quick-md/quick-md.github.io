import { Y, Peer } from './vendor.js'

const PREFIX = 'chordcharts-'    // namespaces our ids on the public PeerJS server
const $ = id => document.getElementById(id)
const songs = new Map()          // your library: id -> {id, name, text}
let currentId = null
let transpose = 0
let size = 16
let session = null               // {host, peer, conns, doc, bound, ignored}

/* ---------- storage: stays in this browser ---------- */
const dbReady = new Promise(resolve => {
  try {
    const req = indexedDB.open('chord-charts', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('songs', { keyPath: 'id' })
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => resolve(null)
  } catch { resolve(null) }
})
const store = async () => (await dbReady)?.transaction('songs', 'readwrite').objectStore('songs')
const save = async song => { songs.set(song.id, song); (await store())?.put(song) }
const forget = async id => { songs.delete(id); (await store())?.delete(id) }
const newId = () => crypto.randomUUID()

/* ---------- chords ---------- */
const CHORD = /^(?:N\.?C\.?|[A-G][#b♯♭]?(?:maj|min|dim|aug|sus|add|no|m|M|°|ø|\+|-|#|b|\d|\([^)\s]*\))*(?:\/[A-G][#b♯♭]?)?)$/
const FILLER = /^(?:\||\|\||:\||\|:|-+|\/+|%|\.+|x\d+|\d+x|\(x\d+\))$/i
const NOTES = ['C','C#','D','Eb','E','F','F#','G','Ab','A','Bb','B']
const PITCH = { C:0, D:2, E:4, F:5, G:7, A:9, B:11 }

function shift(chord) {
  if (!transpose || /^N/.test(chord)) return chord
  return chord.replace(/(^|\/)([A-G])([#b♯♭]?)/g, (_, lead, note, acc) => {
    const step = acc === '#' || acc === '♯' ? 1 : acc ? -1 : 0
    return lead + NOTES[(PITCH[note] + step + transpose + 24) % 12]
  })
}

const isChordLine = line => {
  const tokens = line.trim().split(/\s+/).map(t => t.replace(/^\||\|$/g, '')).filter(Boolean)
  return tokens.some(t => CHORD.test(t)) && tokens.every(t => CHORD.test(t) || FILLER.test(t))
}

const el = (tag, cls, text) => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

// Chords on their own line: keep each one at its original column where possible.
function chordLine(line) {
  const row = el('div', 'l')
  let length = 0
  for (const m of line.matchAll(/\S+/g)) {
    const [, open, body, close] = m[0].match(/^(\|?)(.*?)(\|?)$/)
    const isChord = CHORD.test(body)
    const word = isChord ? open + shift(body) + close : m[0]
    const gap = Math.max(m.index - length, length ? 1 : 0)
    row.append(' '.repeat(gap), isChord ? el('span', 'c', word) : word)
    length += gap + word.length
  }
  return row
}

// Inline style: [Am]lyrics
function inlineLine(line) {
  const row = el('div', 'inline')
  const parts = line.split(/\[([^\]]*)\]/)
  const add = (chord, lyric) => {
    const seg = el('div', 'seg')
    seg.append(el('span', 'c', chord), el('span', '', lyric))
    row.append(seg)
  }
  if (parts[0]) add('', parts[0])
  for (let i = 1; i < parts.length; i += 2)
    add(CHORD.test(parts[i]) ? shift(parts[i]) : `[${parts[i]}]`, parts[i + 1])
  return row
}

function renderLine(raw) {
  const line = raw.replace(/\t/g, '    ')
  const directive = line.match(/^\s*\{\s*([\w-]+)\s*(?::\s*(.*?))?\s*\}\s*$/)
  if (directive) return el('div', 'h', directive[2] ?? directive[1].replace(/_/g, ' '))
  const header = line.match(/^\s*\[([^\]]+)\]\s*$/)
  if (header && !CHORD.test(header[1])) return el('div', 'h', header[1])
  if ([...line.matchAll(/\[([^\]]*)\]/g)].some(m => CHORD.test(m[1]))) return inlineLine(line)
  if (isChordLine(line)) return chordLine(line)
  return el('div', 'l', line)
}

/* ---------- screen ---------- */
const current = () => songs.get(currentId)
const sharedSong = id => session?.doc.getMap('songs').get(id)

function renderView() {
  const song = current()
  $('view').style.fontSize = size + 'px'
  $('view').replaceChildren(...(song
    ? song.text.split('\n').map(renderLine)
    : [el('div', 'l', 'Open a .txt file, or drop one anywhere on this page.')]))
}

function renderList() {
  const sorted = [...songs.values()].sort((a, b) => a.name.localeCompare(b.name))
  $('list').replaceChildren(...sorted.map(song => {
    const b = el('button', song.id === currentId ? 'on' : '', song.name + ' ')
    if (sharedSong(song.id)) b.append(el('span', 'tag', 'shared'))
    b.onclick = () => open(song.id)
    return b
  }))
}

function renderButtons() {
  const has = !!current()
  for (const id of ['toggleEdit','up','down','rename','download','remove','share']) $(id).disabled = !has
  $('share').hidden = !session || session.host || !has || !!sharedSong(currentId)
  for (const id of ['copy','shareAll','leave']) $(id).hidden = !session
  $('start').hidden = !!session
  $('key').textContent = (transpose > 0 ? '+' : '') + transpose
}

function refresh() { renderList(); renderView(); renderButtons() }

function open(id) {
  if (id !== currentId) transpose = 0
  currentId = id
  if (id) sessionStorage.setItem('last', id)
  $('editor').value = current()?.text ?? ''
  present()
  refresh()
}

/* ---------- editing ---------- */
// Turn a textarea change into the smallest insert/delete, so two editors can merge.
function applyDiff(ytext, next) {
  const prev = ytext.toString()
  let start = 0
  while (start < prev.length && start < next.length && prev[start] === next[start]) start++
  let end = 0
  while (end < prev.length - start && end < next.length - start &&
         prev[prev.length - 1 - end] === next[next.length - 1 - end]) end++
  if (start && /[\uD800-\uDBFF]/.test(prev[start - 1])) start--
  if (end && /[\uDC00-\uDFFF]/.test(prev[prev.length - end])) end--
  session.doc.transact(() => {
    ytext.delete(start, prev.length - start - end)
    ytext.insert(start, next.slice(start, next.length - end))
  }, 'local')
}

$('editor').oninput = () => {
  const song = current()
  if (!song) return
  const text = $('editor').value
  const shared = sharedSong(song.id)
  if (shared) applyDiff(shared.get('text'), text)
  save({ ...song, text })
  renderView()
}

/* ---------- live session: the host is the hub, everyone connects to it ---------- */
function share(song) {
  if (sharedSong(song.id)) return
  const entry = new Y.Map()
  entry.set('name', song.name)
  entry.set('text', new Y.Text(song.text))
  session.bound.set(song.id, entry)
  session.doc.transact(() => session.doc.getMap('songs').set(song.id, entry), 'local')
}

const send = (message, except) => {
  for (const conn of session.conns) if (conn !== except && conn.open) conn.send(message)
}

// Host only: put the song that is open on everyone's screen.
function present() {
  if (!session?.host || !current()) return
  share(current())
  send({ type: 'show', id: currentId })
}

const setStatus = text => { $('status').textContent = text }

function newDoc() {
  const doc = new Y.Doc()
  session.doc = doc
  session.bound = new Map()
  doc.on('update', (data, origin) => {
    // local edits go to everyone; the host also passes a guest's edit on to the other guests
    if (origin === 'local') send({ type: 'update', data })
    else if (session.host) send({ type: 'update', data }, origin)
    pull()
  })
}

function receive(message, conn) {
  if (message?.type === 'update') Y.applyUpdate(session.doc, new Uint8Array(message.data), conn)
  if (message?.type === 'show' && !session.host && songs.has(message.id)) open(message.id)
}

// Copy what is in the shared document into your own library.
function pull() {
  const editor = $('editor')
  for (const [id, entry] of session.doc.getMap('songs')) {
    if (session.ignored.has(id) || !(entry instanceof Y.Map)) continue
    const ytext = entry.get('text')
    if (!(ytext instanceof Y.Text)) continue
    const name = String(entry.get('name') || 'Untitled')
    const text = ytext.toString()
    const mine = songs.get(id)
    // First time we see this shared copy: never overwrite a different version of yours.
    if (session.bound.get(id) !== entry) {
      if (mine && mine.text !== text) save({ id: newId(), name: `${mine.name} (my copy)`, text: mine.text })
      session.bound.set(id, entry)
    }
    if (mine?.text === text && mine.name === name) continue
    save({ id, name, text })
    if (id === currentId && editor.value !== text) {
      // keep the cursor in place when someone else types above it
      const before = editor.value
      let same = 0
      while (same < before.length && before[same] === text[same]) same++
      const moved = pos => pos <= same ? pos : Math.max(same, pos + text.length - before.length)
      const { selectionStart, selectionEnd, scrollTop } = editor
      editor.value = text
      editor.setSelectionRange(moved(selectionStart), moved(selectionEnd))
      editor.scrollTop = scrollTop
    }
  }
  refresh()
}

function hostStatus() {
  const n = [...session.conns].filter(c => c.open).length
  setStatus(n ? `Hosting: ${n} connected` : 'Hosting: waiting for others…')
}

function host(code, name, slot) {
  // slot is set while claiming a free room; when resuming after a reload we keep our old id
  const s = session = { host: true, code, name, conns: new Set(), ignored: new Set() }
  newDoc()
  setStatus('Starting session…')
  s.peer = new Peer(PREFIX + code)
  s.peer.on('open', () => {
    sessionStorage.setItem('hosting', JSON.stringify({ code, name }))
    history.replaceState(null, '', '#room=' + code)
    hostStatus()
  })
  s.peer.on('connection', conn => {
    // someone browsing the room list, not joining
    if (conn.metadata?.list) {
      conn.on('open', () => conn.send({ type: 'info', name, players: s.conns.size + 1 }))
      return
    }
    conn.on('open', () => {
      s.conns.add(conn)
      conn.send({ type: 'update', data: Y.encodeStateAsUpdate(s.doc) })
      if (sharedSong(currentId)) conn.send({ type: 'show', id: currentId })
      hostStatus()
    })
    conn.on('data', message => { if (session === s) receive(message, conn) })
    conn.on('close', () => { s.conns.delete(conn); if (session === s) hostStatus() })
  })
  s.peer.on('disconnected', () => setTimeout(() => { if (session === s && !s.peer.destroyed) s.peer.reconnect() }, 2000))
  s.peer.on('error', err => {
    if (session !== s) return
    // just after a reload the server can still think the old page holds our id
    if (err.type !== 'unavailable-id') return setStatus('Connection problem: ' + err.type)
    s.peer.destroy()
    if (slot === undefined) return setTimeout(() => { if (session === s) host(code, name) }, 3000)
    if (slot + 1 < SLOTS) return host(code.slice(0, -1) + (slot + 1), name, slot + 1)
    leave()
    alert('All rooms on this network are in use.')
  })
  present()
  refresh()
}

function join(code) {
  const s = session = { host: false, code, conns: new Set(), ignored: new Set() }
  newDoc()
  let timer
  const retry = why => {
    if (session !== s) return
    clearTimeout(timer)
    setStatus(why + ' Retrying…')
    s.peer.destroy()
    timer = setTimeout(connect, 3000)
  }
  const connect = () => {
    if (session !== s) return
    setStatus('Connecting to host…')
    const peer = s.peer = new Peer()
    const stale = () => session !== s || s.peer !== peer || peer.destroyed
    timer = setTimeout(() => { if (!stale()) retry('Could not reach the host.') }, 15000)
    peer.on('open', () => {
      const conn = peer.connect(PREFIX + code, { reliable: true })
      conn.on('open', () => {
        clearTimeout(timer)
        newDoc()   // start clean; different local versions are kept as copies
        s.conns = new Set([conn])
        setStatus('Connected to host')
        refresh()
      })
      conn.on('data', message => { if (!stale()) receive(message, conn) })
      conn.on('close', () => { if (!stale()) retry('Lost the host.') })
    })
    peer.on('error', err => {
      if (!stale()) retry(err.type === 'peer-unavailable' ? 'Host is not online.' : `Connection problem (${err.type}).`)
    })
  }
  connect()
  refresh()
}

/* ---------- lobby: each network has a few fixed room ids that can be asked "who's there?" ---------- */
const SLOTS = 6
let lister = null
let searches = 0

const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')

// Devices on the same network share a public address. Ask a STUN server what ours is.
function publicAddress() {
  return new Promise(resolve => {
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] })
    let v6 = null
    const done = address => { clearTimeout(timer); pc.close(); resolve(address) }
    const timer = setTimeout(() => done(v6), 4000)
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate) return done(v6)
      const parts = candidate.candidate.split(' ')
      if (parts[7] !== 'srflx') return
      if (!parts[4].includes(':')) done(parts[4])
      // IPv6 differs per device, but the first four groups are usually shared on one network
      else v6 = parts[4].split(':').slice(0, 4).join(':')
    }
    pc.createDataChannel('probe')
    pc.createOffer().then(offer => pc.setLocalDescription(offer)).catch(() => done(null))
  })
}

async function networkId() {
  const address = await publicAddress()
  if (!address) return null
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('net:' + address))
  return hex(new Uint8Array(hash, 0, 8))
}

function stopListing() { searches++; lister?.destroy(); lister = null }

async function findRooms() {
  stopListing()
  const search = ++searches
  $('rooms').replaceChildren()
  $('lobbyNote').textContent = 'Looking for rooms on this network…'
  const net = await networkId()
  if (search !== searches) return
  if (!net) { $('lobbyNote').textContent = 'Could not detect your network. Ask the host for an invite link.'; return }
  const peer = lister = new Peer()
  let found = 0
  peer.on('open', () => {
    for (let slot = 0; slot < SLOTS; slot++) {
      const code = `${net}-${slot}`
      const conn = peer.connect(PREFIX + code, { reliable: true, metadata: { list: true } })
      conn.on('data', info => {
        if (lister !== peer || info?.type !== 'info') return
        found++
        const button = el('button', '', `Join ${info.name} (${info.players} in room)`)
        button.onclick = () => {
          showMenu(null)
          history.replaceState(null, '', '#room=' + code)
          join(code)
        }
        $('rooms').append(button)
        $('lobbyNote').textContent = ''
        conn.close()
      })
    }
  })
  peer.on('error', err => {
    if (lister === peer && err.type !== 'peer-unavailable') $('lobbyNote').textContent = 'Connection problem: ' + err.type
  })
  setTimeout(() => {
    if (lister === peer && !found) $('lobbyNote').textContent = 'No rooms found. Check you are on the same Wi-Fi as the host, or use an invite link.'
  }, 6000)
}

// step: 'choose', 'hostStep', 'joinStep', or null to show the charts
function showMenu(step) {
  stopListing()
  $('home').hidden = !step
  for (const id of ['choose', 'hostStep', 'joinStep']) $(id).hidden = id !== step
  if (step === 'joinStep') findRooms()
}

function leave() {
  const peer = session?.peer
  session = null
  peer?.destroy()
  sessionStorage.removeItem('hosting')
  history.replaceState(null, '', location.pathname)
  setStatus('Not in a session')
  refresh()
  showMenu('choose')
}

async function addFiles(files) {
  for (const file of files) {
    const text = (await file.text()).replace(/\r\n?/g, '\n')
    const name = file.name.replace(/\.(txt|pro|cho)$/i, '')
    const song = { id: newId(), name, text }
    await save(song)
    open(song.id)
  }
}
$('files').onchange = e => { addFiles([...e.target.files]); e.target.value = '' }
document.addEventListener('dragover', e => e.preventDefault())
document.addEventListener('drop', e => { e.preventDefault(); addFiles([...e.dataTransfer.files]) })

$('new').onclick = async () => {
  const name = prompt('Song name')?.trim()
  if (!name) return
  const song = { id: newId(), name, text: '' }
  await save(song)
  open(song.id)
  $('editor').hidden = false
}
$('toggleEdit').onclick = () => { $('editor').hidden = !$('editor').hidden }
$('up').onclick = () => { transpose = (transpose + 1) % 12; refresh() }
$('down').onclick = () => { transpose = (transpose - 1) % 12; refresh() }
$('bigger').onclick = () => { size = Math.min(40, size + 2); renderView() }
$('smaller').onclick = () => { size = Math.max(10, size - 2); renderView() }
$('rename').onclick = () => {
  const song = current()
  const name = prompt('New name', song.name)?.trim()
  if (!name) return
  save({ ...song, name })
  const shared = sharedSong(song.id)
  if (shared) session.doc.transact(() => shared.set('name', name), 'local')
  refresh()
}
$('download').onclick = () => {
  const { name, text } = current()
  const a = el('a')
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
  a.download = name.replace(/[\\/:*?"<>|]/g, '-') + '.txt'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
$('remove').onclick = async () => {
  if (!confirm(`Delete "${current().name}" from this device?`)) return
  session?.ignored.add(currentId)
  await forget(currentId)
  open(null)
}

$('start').onclick = () => showMenu('choose')
$('goHost').onclick = () => showMenu('hostStep')
$('goJoin').onclick = () => showMenu('joinStep')
$('solo').onclick = () => showMenu(null)
for (const back of document.querySelectorAll('.back')) back.onclick = () => showMenu('choose')
$('find').onclick = findRooms
$('create').onclick = async () => {
  $('create').disabled = true
  const net = await networkId()
  $('create').disabled = false
  if ($('hostStep').hidden) return   // they backed out while we were looking
  const name = $('roomName').value.trim() || 'Rehearsal'
  showMenu(null)
  // with no network id the room still works by invite link, it just is not listed
  if (net) host(`${net}-0`, name, 0)
  else host(`${hex(crypto.getRandomValues(new Uint8Array(8)))}-0`, name, 0)
}
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(location.href); $('status').textContent = 'Link copied' }
  catch { prompt('Copy this link', location.href) }
}
$('share').onclick = () => share(current())
$('shareAll').onclick = () => songs.forEach(share)
$('leave').onclick = leave
window.addEventListener('hashchange', () => location.reload())

/* ---------- start ---------- */
const all = await store()
if (all) await new Promise(done => {
  const req = all.getAll()
  req.onsuccess = () => { req.result.forEach(s => songs.set(s.id, s)); done() }
  req.onerror = done
})
const last = sessionStorage.getItem('last')
open(songs.has(last) ? last : songs.keys().next().value ?? null)
const code = location.hash.match(/^#room=([a-f0-9]{16}-\d)$/)?.[1]
if (code) {
  const mine = JSON.parse(sessionStorage.getItem('hosting') ?? 'null')
  if (mine?.code === code) host(code, mine.name)
  else join(code)
} else showMenu('choose')
