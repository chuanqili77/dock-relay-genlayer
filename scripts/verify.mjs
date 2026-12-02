import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {reader,read,consensusAgreed,leaderReceipt} from '../chain.js'

const file = relative => readFile(new URL('../'+relative,import.meta.url),'utf8')
const deployment = JSON.parse(await file('evidence/deployment.json'))
const source = await file('contracts/dock_relay.py')
assert.equal(Number(await reader.getChainId()),61999)
assert.equal(createHash('sha256').update(source).digest('hex'),deployment.sha256)
assert.equal(await reader.getContractCode(deployment.address),source)
const lint = await file('evidence/lint.txt')
assert.match(lint,/Lint passed/)
assert.ok(lint.includes(deployment.sha256))

async function receipt(hash,error,sender) {
  const tx = await reader.getTransaction({hash})
  assert.equal(tx.statusName,'FINALIZED')
  assert.ok(consensusAgreed(tx))
  assert.equal(tx.to_address?.toLowerCase(),deployment.address.toLowerCase())
  if (sender) assert.equal(tx.from_address?.toLowerCase(),sender.toLowerCase())
  const leader = leaderReceipt(tx)
  if (error) {
    assert.notEqual(leader.execution_result,'SUCCESS')
    assert.match(JSON.stringify(leader.result.payload),new RegExp(error))
  } else assert.equal(leader.execution_result,'SUCCESS')
  console.log(hash,tx.statusName,leader.execution_result,error ?? '')
}
await receipt(deployment.hash)
const script = JSON.parse(await file('evidence/script.json'))
assert.equal(script.address,deployment.address)
assert.ok(script.cases.some(item=>item.final?.status==='ACCEPTED'))
assert.ok(script.cases.some(item=>item.final?.status==='HELD'))
for(const item of script.cases) {
  for(const tx of Object.values(item.transactions)) await receipt(tx.hash,tx.expectedError,tx.sender)
  assert.deepEqual(await read(deployment.address,'get_dispatch',[item.id]),item.final)
}
let browser
try {browser=JSON.parse(await file('evidence/browser.json'))}
catch (error) {if (error.code !== 'ENOENT') throw error}
if (browser) {
  for (const [method,hash] of Object.entries(browser.hashes))
    await receipt(hash,undefined,browser.signers[Number(method==='accept')])
  const result=await read(deployment.address,'get_dispatch',[browser.id])
  assert.equal(result.status,'ACCEPTED')
  assert.equal(result.accepted_by.toLowerCase(),browser.signers[1].toLowerCase())
  console.log('Browser case',browser.id,result.status)
}
