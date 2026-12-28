import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = await build({
  entryPoints: ['src/renderer/src/services/commercial/birthdayService.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  tsconfig: 'tsconfig.web.json',
  logLevel: 'silent'
})
const dir = await mkdtemp(join(tmpdir(), 'sj-bday-'))
const file = join(dir, 'b.mjs')
await writeFile(file, out.outputFiles[0].text)
const bday = await import(file)

/** 더미 고객 — 실존 인물 아님. 생년월일은 rrn(가짜)에서 나온다. */
const cust = (id, name, rrn, extra = {}) => ({ id, name, rrn, tags: [], status: 'new', attachments: [], registeredInsurers: [], createdAt: '', updatedAt: '', ...extra })
const FROM = new Date(2026, 11, 27) // 2026-12-27

test('생일 목록: 같은 고객이 두 줄 들어와도(같은 id) 한 번만 — 7일 안 생일 수와 목록이 일치한다', () => {
  const list = [
    cust('c-1', '가상하나', '990101-1000000'), // 01-01 → D-5
    cust('c-1', '가상하나', '990101-1000000'), // 같은 id 중복
    cust('c-2', '가상둘', '991227-2000000'), // 오늘 생일
    cust('c-3', '가상셋', '950615-1000000') // 6월 — 7일 밖
  ]
  const soon = bday.upcomingBirthdays(bday.toBirthdays(list, FROM), 7)
  assert.deepEqual(soon.map((b) => b.customer.name), ['가상둘', '가상하나'])
  assert.equal(soon.length, 2, '중복 줄을 빼고 센다')
  assert.deepEqual(soon.map((b) => b.dDay), [0, 5])
})

test('생일 목록: 다른 id 라도 이름+생년월일이 같으면 한 사람으로 본다 (구하준 오늘 2번 버그)', () => {
  const list = [
    cust('c-a', '가상하나', '990101-1000000'),
    cust('c-b', '가상하나', '990101-1000000'), // 다른 id, 같은 이름·생일
    cust('c-c', '가상하나', '900101-1000000') // 같은 이름이지만 다른 생년월일 — 다른 사람으로 남는다
  ]
  const all = bday.toBirthdays(list, FROM)
  assert.equal(all.length, 2)
  assert.deepEqual(all.map((b) => b.customer.id), ['c-a', 'c-c'])
})

test('생일 목록: 생일 정보가 없는 고객은 빠지고, 다음 생일 D-day 계산은 그대로', () => {
  const list = [cust('c-1', '가상하나', '991229-1000000'), cust('c-2', '가상무자료', '')]
  const all = bday.toBirthdays(list, FROM)
  assert.equal(all.length, 1)
  assert.equal(all[0].dDay, 2)
  assert.deepEqual(bday.upcomingBirthdays(all, 7).map((b) => `${b.customer.name} D-${b.dDay}`), ['가상하나 D-2'])
})
