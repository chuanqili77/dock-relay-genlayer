import './style.css'
import {reader, explorer, read, waitForFinality} from '../chain.js'
import deployment from '../evidence/deployment.json'
import cases from '../evidence/cases.json'
import {wallets} from './wallet.js'

const address = deployment.address
const app = document.querySelector('#app')
const infoUrl = 'https://gbfs.citibikenyc.com/gbfs/en/station_information.json'
const statusUrl = 'https://gbfs.citibikenyc.com/gbfs/en/station_status.json'
const words = {PENDING:'Awaiting verification',ASSIGNED:'Meetup assigned',ACCEPTED:'Handoff accepted',HELD:'Dispatch paused',
  READY:'Meets requirement',UNAVAILABLE:'Rentals unavailable',INSUFFICIENT:'Below required bikes'}
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c])
const short = value => value ? value.slice(0,6)+'…'+value.slice(-4) : '—'
const same = (a,b) => a && b && a.toLowerCase() === b.toLowerCase()
const stage = document.createElement('dialog')
document.body.append(stage)
let identity = {}, selected, current, stations = [], chosen = [], notice = '', tx, busy = false, failedRead = false, pendingRead, revision = 0
let balanceLabel = 'Unavailable'
const setIdentity = value => {
  if (identity.address !== value.address || identity.network !== value.network) stage.querySelector('#copy')?.closest('dialog')?.close()
  identity = value
  chrome()
  updateActions()
}
app.innerHTML = `<header><a href="#" class="brand">Dock<span>Relay</span></a><nav><button type="button" id="show-records">Field log</button><button id="connect" type="button">Connect Wallet</button></nav></header>
<aside id="network" hidden><span>Stable Studionet required</span><button id="switch" type="button">Switch network</button></aside>
<div class="canvas"><section class="intro"><p class="eyebrow">NEW YORK · BIKE SHARE DISPATCH</p><h1>Meet at<br><em>the dock.</em></h1>
<p>Pick your meetup stations. Verify live rental capacity. Hand off the first available stop to your ride lead.</p>
<div class="introductions"><button id="new" class="primary">Plan a meetup</button><a href="#lookup">Find a dispatch ↓</a></div></section>
<section class="route" aria-labelledby="route-title"><div class="route-top"><span class="eyebrow">DISPATCH ROUTE</span><span>NYC / GBFS</span></div><div class="route-body" id="route" aria-live="polite"></div><div class="route-foot"><a href="${statusUrl}" target="_blank" rel="noreferrer">Citi Bike station feed</a><span>Availability is observed at verification.</span></div></section></div>
<section class="work" id="lookup"><div><span class="eyebrow">PUBLIC RECORDS</span><h2>Field log</h2><p>Follow the station decision and handoff from the chain.</p></div>
<div><form id="lookup-form"><label for="ticket">Dispatch number</label><div class="line"><input id="ticket" type="number" min="1" required><button class="primary">Open record</button></div></form><div id="cases"></div></div></section>
<section id="compose" class="work" hidden><div><span class="eyebrow">RIDE PLANNING</span><h2>Set the order.</h2><p>Choose two to four stops in priority order and nominate the wallet that can accept the handoff.</p></div>
<form id="draft"><label>Meetup name<input name="label" minlength="3" maxlength="64" required placeholder="Saturday waterfront ride"></label>
<label>Ride lead wallet<input name="recipient" pattern="0x[0-9a-fA-F]{40}" required placeholder="0x…"></label>
<label>Minimum bikes<input name="minimum" type="number" min="1" max="20" value="4" required></label>
<label>Find a Citi Bike station<input id="search" autocomplete="off" placeholder="Station name"></label><div id="choices"></div><ol id="chosen"></ol>
<div id="draft-action"></div></form></section>
<section id="activity" aria-live="polite"></section>
<footer><strong>Dock Relay</strong><span>Stable Studionet · 61999</span>${address ? `<a href="${explorer}/address/${address}">Contract</a>` : ''}</footer>`
const $ = id => document.getElementById(id)
const wallet = wallets(setIdentity)
let write = (payload, account) => wallet.write(payload, account)
function chrome() {
  if (!$('connect')) return
  $('connect').textContent = identity.connecting ? 'Connecting…' : identity.address ? short(identity.address)+' ▾' : 'Connect Wallet'
  $('connect').disabled = identity.connecting
  $('network').hidden = !identity.address || Number(identity.network) === 61999
}
function eventNotice(message) {
  notice = message
  $('activity').innerHTML = notice ? `<p role="status">${esc(notice)} ${tx ? `<a href="${explorer}/tx/${tx}">Transaction</a>` : ''} ${failedRead ? '<button id="retry" class="primary">Retry readback</button>' : ''}</p>` : ''
  if (failedRead) $('retry').onclick = retryRead
}
const nameOf = id => stations.find(station => station.station_id === id)?.name ??
  cases.flatMap(item => item.stations ?? []).find(station => station.id === id)?.name ?? id
function renderRoute(message = '') {
  if (!current) {
    $('route').innerHTML = `<h2 id="route-title">The first<br>ready stop.</h2><ol class="stops overview"><li>Rank meetup stations</li><li>Verify available bikes</li><li>Accept the handoff</li></ol><p>${esc(message || 'Choose a public dispatch below to inspect its route.')}</p>`
    return
  }
  const e = cases.find(item => item.id === selected)
  const status = current.status
  const next = {PENDING:'The dispatch owner can verify the route.',ASSIGNED:'The nominated ride lead can accept the meetup.',
    HELD:'Each proposed stop missed the requirement. Plan a new dispatch to try again.',ACCEPTED:'The nominated ride lead accepted the selected meetup.'}[status]
  $('route').innerHTML = `<span class="eyebrow">NO. ${selected} · ${words[status]}</span><h2 id="route-title">${esc(current.label)}</h2>
    <p>${current.minimum} bikes minimum · first qualifying station wins</p>
    <ol class="stops">${current.stations.map((id,i) => `<li class="${id === current.selected ? 'winner' : ''}"><strong>${esc(nameOf(id))}</strong><small>${esc(words[current.findings[i]] ?? 'Awaiting verification')}${id === current.selected ? ' · selected meetup' : ''}</small></li>`).join('')}</ol>
    <p class="participants">Owner <code>${esc(current.owner)}</code><br>Ride lead <code>${esc(current.recipient)}</code></p><p>${next}</p>
    ${e ? `<div class="receipt-links">${Object.entries(e.transactions).map(([key,hash]) => `<a href="${explorer}/tx/${hash}">${esc(key)}</a>`).join('')}</div>` : ''}<div id="route-actions"></div>`
  updateActions()
}
function updateActions() {
  const canWrite = address && identity.address && Number(identity.network) === 61999 && !busy && !failedRead
  const action = $('route-actions')
  if (action) {
    const role = same(identity.address,current.owner) ? 'Dispatch owner' : same(identity.address,current.recipient) ? 'Nominated ride lead' : 'Visitor'
    action.innerHTML = `<small>${role}</small>`
    if (same(identity.address,current.owner) && current.status === 'PENDING')
      action.innerHTML += `<button id="resolve" class="primary" ${canWrite?'':'disabled'}>Verify route</button>`
    if (same(identity.address,current.recipient) && current.status === 'ASSIGNED')
      action.innerHTML += `<button id="accept" class="primary" ${canWrite?'':'disabled'}>Accept meetup</button>`
    if ($('resolve')) $('resolve').onclick = () => confirm('resolve',[selected],'Verify live station capacity',selected)
    if ($('accept')) $('accept').onclick = () => confirm('accept',[selected],'Accept the assigned meetup',selected)
  }
  const draft = $('draft-action')
  if (draft) draft.innerHTML = `<button class="primary" ${canWrite?'':'disabled'}>Review dispatch</button>${!identity.address ? '<p>Connect a wallet to create the dispatch.</p>' : ''}`
}
async function openTicket(ticket) {
  const generation = ++revision
  if (!address) throw Error('No Studionet deployment is configured.')
  const result = await read(address,'get_dispatch',[ticket])
  if (generation !== revision) return
  selected = ticket
  current = result
  $('ticket').value = ticket
  if (result) history.replaceState(null,'','#dispatch-'+ticket)
  renderRoute(result ? '' : 'Dispatch not found.')
  return result
}
async function readAfter(ticket, method, args) {
  if (method === 'open_dispatch') {
    ticket = Number(await reader.readContract({address,functionName:'lookup',args:[pendingRead.account,args[4]],transactionHashVariant:'latest-final'}))
    if (!Number.isSafeInteger(ticket) || ticket < 1) throw Error('The new dispatch could not be read back.')
  }
  const state = await openTicket(ticket)
  if (!state || (method === 'resolve' && !['ASSIGNED','HELD','ACCEPTED'].includes(state.status)) ||
      (method === 'accept' && state.status !== 'ACCEPTED')) throw Error('Expected final state was not returned.')
}
async function retryRead() {
  try {
    await readAfter(...pendingRead.args)
    failedRead = false
    eventNotice('Finalized and executed successfully. Latest chain state loaded.')
  } catch (error) {
    eventNotice('Execution succeeded. Chain state is still unavailable. '+error.message)
  }
  updateActions()
}
function showDialog(html) {
  stage.innerHTML = `<div class="dialog-top"><button class="dismiss" aria-label="Close">×</button></div>${html}`
  stage.querySelector('.dismiss').onclick = () => stage.close()
  if (!stage.open) stage.showModal()
}
function confirm(method,args,description,ticket) {
  const account = identity.address
  showDialog(`<h2>Review action</h2><p>${esc(description)}</p><dl><dt>Wallet</dt><dd>${esc(account)}</dd><dt>Network</dt><dd>Stable Studionet · 61999</dd><dt>Protocol fee</dt><dd>Quoted in test GEN at submission</dd></dl><button class="primary" id="sign">Sign in wallet</button>`)
  $('sign').onclick = async () => {
    stage.close()
    busy = true
    tx = undefined
    updateActions()
    eventNotice('Waiting for wallet signature…')
    try {
      tx = await write({address,functionName:method,args},account)
      eventNotice('Submitted. Waiting for consensus…')
      await waitForFinality(tx, status => eventNotice('Transaction status · '+status))
      pendingRead = {account,args:[ticket,method,args]}
      failedRead = true
      await retryRead()
    } catch (error) {
      const reasons = {LEADER_ONLY:'Only the dispatch owner can verify the route.',ALREADY_RESOLVED:'This route has already been verified.',
        RECIPIENT_ONLY:'Only the nominated ride lead can accept.',NO_OPEN_ASSIGNMENT:'No active meetup can be accepted.',
        FEED_INCOMPLETE_OR_INVALID:'Station data is incomplete. Check your station choices and retry after the feed recovers.'}
      const code = Object.keys(reasons).find(key => error.message.includes(key))
      eventNotice(error.code === 4001 ? 'Signature declined. You can review and sign again.' : code ? reasons[code] : error.message)
    } finally {busy=false;updateActions()}
  }
}
async function connect(option) {
  try {await wallet.connect(option);stage.close();eventNotice('')}
  catch (error) {eventNotice('Wallet authorization failed. '+error.message)}
}
$('connect').onclick = async () => {
  if (identity.address) {
    const account = identity.address
    showDialog(`<h2>${esc(identity.selected.info.name)}</h2><p><code>${esc(account)}</code></p><p>Network · ${Number(identity.network) === 61999 ? 'Stable Studionet' : esc(identity.network)}</p><p id="balance">Fetching balance…</p><button id="copy">Copy address</button> <button id="disconnect">Disconnect</button> <button id="change">Change wallet</button>`)
    $('copy').onclick = async () => {try {await navigator.clipboard.writeText(account);$('copy').textContent='Copied'} catch {eventNotice('Clipboard unavailable.')}}
    $('disconnect').onclick = () => {wallet.disconnect();setIdentity({});stage.close()}
    $('change').onclick = chooser
    const output = $('balance')
    try {balanceLabel = (await reader.getBalance({address:account})).toString()+' wei on Studionet'}
    catch {balanceLabel='Balance unavailable'}
    output.textContent = balanceLabel
  } else if (identity.options?.length === 1) await connect(identity.options[0])
  else chooser()
}
function chooser() {
  const options = identity.options ?? []
  showDialog(`<h2>Connect wallet</h2>${options.length ? options.map((item,i) => `<button class="wallet-option" data-wallet="${i}">${esc(item.info.name)}</button>`).join('') :
    '<p>No wallet extension detected. Install MetaMask or OKX Wallet and reload this page.</p>'}`)
  stage.querySelectorAll('[data-wallet]').forEach(node => node.onclick = () => {
    if (!identity.connecting) void connect(options[Number(node.dataset.wallet)])
  })
}
$('switch').onclick = () => wallet.switchNetwork().catch(error => eventNotice(error.message))
$('show-records').onclick = () => $('lookup').scrollIntoView()
$('new').onclick = () => {$('compose').hidden = false;$('compose').scrollIntoView()}
$('lookup-form').onsubmit = event => {event.preventDefault();openTicket(Number($('ticket').value)).catch(error => eventNotice(error.message))}
$('cases').innerHTML = cases.map(item => `<button class="case" data-ticket="${item.id}">${esc(item.title)}</button>`).join('')
$('cases').querySelectorAll('button').forEach(node => node.onclick = () => openTicket(Number(node.dataset.ticket)).catch(error => eventNotice(error.message)))
function renderChoices() {
  const query = $('search').value.toLowerCase().trim()
  const results = query ? stations.filter(s => s.name.toLowerCase().includes(query) && !chosen.includes(s.station_id)).slice(0,6) : []
  $('choices').innerHTML = results.map((s,i) => `<button type="button" data-choice="${i}">${esc(s.name)} +</button>`).join('')
  $('choices').querySelectorAll('button').forEach(node => node.onclick = () => {
    if (chosen.length < 4) {chosen.push(results[Number(node.dataset.choice)].station_id);$('search').value='';renderChoices()}
  })
  $('chosen').innerHTML = chosen.map((key,i) => `<li>${esc(nameOf(key))} <button type="button" data-index="${i}" aria-label="Remove ${esc(nameOf(key))}">×</button></li>`).join('')
  $('chosen').querySelectorAll('button').forEach(node => node.onclick = () => {chosen.splice(Number(node.dataset.index),1);renderChoices()})
}
$('search').oninput = renderChoices
$('draft').onsubmit = event => {
  event.preventDefault()
  const data = new FormData(event.target)
  if (chosen.length < 2) return eventNotice('Choose at least two stations.')
  if (same(identity.address,data.get('recipient'))) return eventNotice('Choose a ride lead wallet different from the dispatch owner.')
  confirm('open_dispatch',[data.get('label'),data.get('recipient'),chosen.join(','),Number(data.get('minimum')),crypto.randomUUID().replaceAll('-','')],'Open '+data.get('label').trim()+' · '+chosen.map(nameOf).join(' → ')+' · '+data.get('minimum')+' bikes minimum · ride lead '+short(data.get('recipient')))
}
if (import.meta.env.VITE_BROWSER_ACCEPTANCE === '1') {
  const {installAcceptance} = await import('./test-wallet.js')
  installAcceptance({setIdentity, eventNotice, setWriter: signer => {write = signer}})
}
chrome()
updateActions()
renderRoute()
const deepLink = /^#dispatch-(\d+)$/.exec(location.hash)
if (deepLink || cases.length) {
  renderRoute('Reading the finalized dispatch…')
  openTicket(deepLink ? Number(deepLink[1]) : cases[0].id).catch(error => renderRoute(error.message))
}
fetch(infoUrl).then(response => {
  if (!response.ok) throw Error('Station directory unavailable.')
  return response
}).catch(() => fetch(import.meta.env.BASE_URL+'stations.json')).then(response => {
  if (!response.ok) throw Error('Station directory unavailable.')
  return response.json()
}).then(payload => {
  stations = payload.data.stations
  renderChoices()
  if (current) renderRoute()
}).catch(() => {$('search').placeholder = 'Station directory unavailable'; $('search').disabled=true})
