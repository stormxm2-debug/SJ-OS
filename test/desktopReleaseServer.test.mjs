// 데스크톱 설치본이 서버에 연결되지 않은 데모 상태로 배포되던 문제(v1.0.63)의 재발 방지.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const workflow = read('.github/workflows/release-desktop.yml')
const client = read('src/renderer/src/services/commercial/supabaseClient.ts')
const envValue = (name) => workflow.match(new RegExp(`^\\s+${name}: (\\S+)$`, 'm'))?.[1]

test('데스크톱 배포는 웹 앱과 같은 서버 주소로 빌드한다', () => {
  assert.ok(envValue('VITE_SUPABASE_URL'))
  assert.equal(envValue('VITE_SUPABASE_URL'), client.match(/https:\/\/[a-z]+\.supabase\.co/)?.[0])
})

test('데스크톱 배포는 웹 앱과 같은 공개용(anon) 키로 빌드한다', () => {
  const key = envValue('VITE_SUPABASE_ANON_KEY')
  assert.ok(key)
  assert.equal(key, client.match(/'(eyJ[\w.-]+)'/)?.[1])
  const payload = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8'))
  assert.equal(payload.role, 'anon')
})
