import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {readFile,writeFile} from 'node:fs/promises'
import {createAccount,createClient} from 'genlayer-js'
import {chain,reader,read,waitForFinality,consensusAgreed,leaderReceipt} from '../chain.js'

import {fund} from './faucet.mjs'
import {transactionFees} from '../fees.js'

const root = name => new URL('../evidence/'+name, import.meta.url)
const {address} = JSON.parse(await readFile(root('deployment.json'),'utf8'))
assert.match(address,/^0x[0-9a-f]{40}$/i)
assert.equal(Number(await reader.getChainId()),61999)
assert.equal(BigInt(await reader.request({method:'eth_gasPrice',params:[]})),0n)
const [feed,directory] = await Promise.all(['station_status','station_information'].map(async resource => {
  const response = await fetch('https://gbfs.citibikenyc.com/gbfs/en/'+resource+'.json')
  assert.ok(response.ok)
  return response.json()
}))
const active = feed.data.stations.filter(s => s.is_renting && s.is_installed && s.num_bikes_available >= 12)
const inactive = feed.data.stations.filter(s => !s.is_renting && !s.is_installed)
assert.ok(active.length >= 2 && inactive.length >= 2)
const names = new Map(directory.data.stations.map(s=>[s.station_id,s.name]))
const evidence = {network:61999, signer:'SDK ephemeral script accounts', address, cases:[]}
let checkpoint = Promise.resolve()
function save() {
  checkpoint = checkpoint.then(()=>writeFile(root('script.json'), JSON.stringify(evidence,null,2)+'\n'))
  return checkpoint
}
async function run(title, observed, held) {
  const owner = createAccount()
  const nominee = createAccount()
  await Promise.all([fund(owner),fund(nominee)])
  const entry = {title, held, candidateSnapshot: observed.map(s=>({...s,name:names.get(s.station_id)})),
    feedLastUpdated:feed.last_updated, participants:{owner:owner.address,nominee:nominee.address}, transactions:{}}
  evidence.cases.push(entry)
  async function submit(label, signer, functionName, args, expectedError) {
    const client = createClient({chain,account:signer})
    const hash = await client.writeContract({address,functionName,args,leaderOnly:false,value:0n,fees:await transactionFees(client,signer.address)})
    const item = {hash,sender:signer.address,functionName,args,...(expectedError?{expectedError}:{})}
    entry.transactions[label] = item
    console.log(title,label,hash)
    await save()
    if (expectedError) await assert.rejects(waitForFinality(hash),new RegExp(expectedError))
    const receipt = expectedError ? await reader.getTransaction({hash}) : await waitForFinality(hash)
    assert.ok(receipt.status === 7 || receipt.statusName === 'FINALIZED')
    assert.ok(consensusAgreed(receipt))
    const leader = leaderReceipt(receipt)
    if (expectedError) {
      assert.notEqual(leader.execution_result,'SUCCESS')
      item.actualError = leader.result.payload
      assert.match(JSON.stringify(item.actualError),new RegExp(expectedError))
    } else assert.equal(leader.execution_result,'SUCCESS')
    Object.assign(item,{status:'FINALIZED',consensus:'MAJORITY_AGREE',execution:leader.execution_result})
    await save()
  }
  const ref = randomBytes(16).toString('hex')
  const args = [title,nominee.address,observed.map(item=>item.station_id).join(','),held?20:1,ref]
  await submit('Open',owner,'open_dispatch',args)
  entry.id = Number(await reader.readContract({address,functionName:'lookup',args:[owner.address,ref],transactionHashVariant:'latest-final'}))
  assert.ok(entry.id > 0)
  const latest = () => read(address,'get_dispatch',[entry.id])
  assert.equal((await latest()).status,'PENDING')
  await submit('Verification',owner,'resolve',[entry.id])
  const resolved = await latest()
  assert.equal(resolved.status,held?'HELD':'ASSIGNED')
  if (held) {
    await submit('Paused handoff',nominee,'accept',[entry.id],'NO_OPEN_ASSIGNMENT')
    assert.deepEqual(await latest(),resolved)
  } else {
    assert.equal(resolved.selected,resolved.stations[resolved.findings.indexOf('READY')])
    await submit('Handoff',nominee,'accept',[entry.id])
    assert.equal((await latest()).accepted_by.toLowerCase(),nominee.address.toLowerCase())
    await Promise.all([
      submit('Repeated handoff',nominee,'accept',[entry.id],'NO_OPEN_ASSIGNMENT'),
      submit('Owner cannot accept',owner,'accept',[entry.id],'RECIPIENT_ONLY')
    ])
  }
  entry.final = await latest()
  assert.equal(entry.final.status,held?'HELD':'ACCEPTED')
  await save()
}
await Promise.all([
  run('Village morning meetup',active.slice(0,2),false),
  run('Unavailable dock fallback',inactive.slice(0,2),true)
])
await writeFile(root('cases.json'),JSON.stringify(evidence.cases.sort((a,b)=>Number(a.held)-Number(b.held)).map(entry=>({
  id:entry.id,title:entry.title,stations:entry.candidateSnapshot.map(s=>({id:s.station_id,name:s.name})),
  transactions:Object.fromEntries(Object.entries(entry.transactions).filter(([,item])=>item.execution==='SUCCESS').map(([label,item])=>[label,item.hash]))
})),null,2)+'\n')
