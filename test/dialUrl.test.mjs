/**
 * PC 앱의 전화 링크 — 번호 모양일 때만 전화 프로그램으로 넘긴다.
 * 실행: node --test test/dialUrl.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const out = await build({ entryPoints: [resolve('src/main/dialUrl.ts')], bundle: true, format: 'esm', write: false, platform: 'node', logLevel: 'silent' })
const { dialUrl } = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`)

test('앱이 쓰는 번호 모양은 숫자만 남겨 넘긴다', () => {
  assert.equal(dialUrl('tel:01012345678'), 'tel:01012345678')
  assert.equal(dialUrl('tel:010-1234-5678'), 'tel:01012345678', '줄표')
  assert.equal(dialUrl('tel:1588-1234'), 'tel:15881234', '보험사 고객센터')
  assert.equal(dialUrl('tel:+82%2010-1234-5678'), 'tel:+821012345678', '나라 번호와 빈칸')
  assert.equal(dialUrl('TEL:(02)1234.5678'), 'tel:0212345678')
})

test('번호가 아니면 넘기지 않는다', () => {
  for (const url of [
    'tel:',
    'tel:010',
    'tel:010-****-5678',
    'tel:*%2306%23',
    'tel:01012345678;ext=1',
    'tel:01012345678?body=x',
    'tel:01012345678,,1',
    'tel:01012345678%0A',
    'tel:01012345678\n',
    'tel:010+12345678',
    'tel:1234567890123456',
    'tel:01012345678 /c calc',
    'tel://01012345678',
    'sms:01012345678',
    'file:///C:/Windows/System32/calc.exe',
    'ms-settings:',
    'javascript:alert(1)',
    'https://example.com/tel:01012345678'
  ])
    assert.equal(dialUrl(url), null, JSON.stringify(url))
})
