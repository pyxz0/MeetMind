import { test } from 'node:test'
import assert from 'node:assert/strict'
import { verifySession } from '../src/utils/sessionRecovery.ts'

test('offline, timeout and server failure keep the saved session pending verification', async () => {
  for (const error of [new Error('offline'), { code: 'ECONNABORTED' }, { response: { status: 503 } }, { response: { status: 403 } }]) {
    assert.deepEqual(await verifySession(async () => { throw error }, () => assert.fail('must not reset space')), { state: 'retry' })
  }
})

test('an explicit authentication failure returns expired', async () => {
  assert.deepEqual(await verifySession(async () => { throw { response: { status: 401 } } }, () => {}), { state: 'expired' })
})

test('revoked space is reset once and the verified account is recovered', async () => {
  let calls = 0, resets = 0
  const user = { id: 3, activeTenantId: 'available' }
  const result = await verifySession(async () => {
    if (++calls === 1) throw { response: { status: 403, data: { code: 'TENANT_ACCESS_REVOKED' } } }
    return user
  }, () => resets++)
  assert.deepEqual(result, { state: 'ready', user }); assert.equal(resets, 1); assert.equal(calls, 2)
})

test('failed space recovery is bounded and does not grant account access', async () => {
  let calls = 0
  const result = await verifySession(async () => { calls++; throw { response: { status: 403, data: { code: 'TENANT_ACCESS_REVOKED' } } } }, () => {})
  assert.deepEqual(result, { state: 'retry' }); assert.equal(calls, 2)
})
