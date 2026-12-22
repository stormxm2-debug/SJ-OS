import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

class MemoryStorage {
  constructor(seed = {}) {
    this.map = new Map(Object.entries(seed))
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null
  }
  setItem(k, v) {
    this.map.set(k, String(v))
  }
  removeItem(k) {
    this.map.delete(k)
  }
  clear() {
    this.map.clear()
  }
  key(i) {
    return [...this.map.keys()][i] ?? null
  }
  get length() {
    return this.map.size
  }
}

const LEGACY = 'sj-os:auto-login:v1'
const PHONE = 'sj-os:auto-login-phone:v1'
const LEGACY_VALUE = Buffer.from(JSON.stringify({ phone: '01012345678', password: 'secret-pw-123' })).toString('base64')

// 레거시(비밀번호 저장) 키가 남은 상태에서 모듈을 불러온다 — 로드 즉시 지워져야 한다.
globalThis.localStorage = new MemoryStorage({ [LEGACY]: LEGACY_VALUE })

const output = await build({
  entryPoints: ['src/renderer/src/services/commercial/autoLoginStore.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent'
})
const dir = await mkdtemp(join(tmpdir(), 'sj-autologin-'))
const file = join(dir, 'module.mjs')
await writeFile(file, output.outputFiles[0].text)
const mod = await import(pathToFileURL(file).href)

test('모듈 로드 시 남아 있던 레거시 비밀번호 키를 즉시 지운다', () => {
  assert.equal(globalThis.localStorage.getItem(LEGACY), null)
})

test('자동 로그인은 휴대폰 번호만 저장하고 비밀번호는 저장하지 않는다', () => {
  const store = new MemoryStorage()
  globalThis.localStorage = store
  mod.setAutoLogin({ phone: ' 010-1234-5678 ', password: 'must-not-be-stored' })
  assert.equal(store.getItem(LEGACY), null)
  const raw = store.getItem(PHONE)
  assert.ok(raw)
  assert.deepEqual(JSON.parse(raw), { phone: '010-1234-5678' })
  assert.ok(!raw.includes('must-not-be-stored') && !raw.includes('password'))
  assert.deepEqual(mod.getAutoLogin(), { phone: '010-1234-5678' })
  assert.equal(mod.hasAutoLogin(), true)
})

test('조회·저장 시 남아 있던 레거시 비밀번호 키를 지운다', () => {
  const s1 = new MemoryStorage({ [LEGACY]: LEGACY_VALUE })
  globalThis.localStorage = s1
  assert.equal(mod.getAutoLogin(), null)
  assert.equal(s1.getItem(LEGACY), null)

  const s2 = new MemoryStorage({ [LEGACY]: LEGACY_VALUE })
  globalThis.localStorage = s2
  mod.setAutoLogin({ phone: '010-9999-8888' })
  assert.equal(s2.getItem(LEGACY), null)
  assert.ok(!JSON.stringify([...s2.map]).includes('secret-pw-123'))
})

test('로그아웃/해제 시 저장된 번호와 레거시 키를 모두 지운다', () => {
  const store = new MemoryStorage({ [LEGACY]: LEGACY_VALUE })
  globalThis.localStorage = store
  mod.setAutoLogin({ phone: '010-1111-2222' })
  assert.ok(store.getItem(PHONE))
  mod.clearAutoLogin()
  assert.equal(store.getItem(PHONE), null)
  assert.equal(store.getItem(LEGACY), null)
  assert.equal(mod.getAutoLogin(), null)
})

test('빈 휴대폰 번호는 저장하지 않는다', () => {
  const store = new MemoryStorage()
  globalThis.localStorage = store
  mod.setAutoLogin({ phone: '   ' })
  assert.equal(store.getItem(PHONE), null)
})
