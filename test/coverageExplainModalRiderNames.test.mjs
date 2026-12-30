/**
 * 보장분석표 상세 팝업 — '회사별' 금액 아래에 그 금액을 이루는 원본 특약 이름·개별 금액을 원문 그대로 보여 준다.
 * 정적 렌더(합성 더미)라 실고객 정보 없음.
 * 실행: node --test test/coverageExplainModalRiderNames.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'

const entry = `
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CoverageExplainModal } from './src/renderer/src/components/coverage/CoverageExplainModal'
export const renderModal = (props) => renderToStaticMarkup(h(CoverageExplainModal, props))
`
async function load() {
  const output = await build({
    stdin: { contents: entry, loader: 'tsx', resolveDir: resolve('.') },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    write: false,
    tsconfig: 'tsconfig.web.json',
    jsx: 'automatic',
    loader: { '.ttf': 'text', '.png': 'text', '.jpg': 'text', '.svg': 'text' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    logLevel: 'silent'
  })
  const dir = await mkdtemp(join(tmpdir(), 'sj-coverage-modal-'))
  const file = join(dir, 'module.cjs')
  await writeFile(file, output.outputFiles[0].text)
  return createRequire(import.meta.url)(file)
}
const { renderModal } = await load()

const explain = { kind: 'gone', headline: '바꾼 뒤에는 이 보장이 없습니다', pros: [], cons: ['이 보장은 이후 보험에 들어 있지 않습니다. 필요하면 기존 보험을 유지하세요.'] }

test('회사별 각 금액 아래에 원본 특약 이름과 개별 금액이 한 줄씩 원문 그대로 보인다', () => {
  const html = renderModal({
    title: '뇌혈관 진단',
    explain,
    beforeText: '6,000만원',
    afterText: '',
    companies: [
      { name: '현대해상', value: '2,000만원', side: 'before', items: [{ label: '뇌혈관질환진단담보', amount: '2,000만원' }] },
      { name: '현대해상', value: '4,000만원', side: 'before', items: [{ label: '(갱신)뇌혈관질환진단비', amount: '4,000만원' }] }
    ],
    onClose: () => {}
  })
  assert.ok(html.includes('회사별'))
  for (const text of ['현대해상', '2,000만원', '4,000만원', '뇌혈관질환진단담보', '(갱신)뇌혈관질환진단비']) assert.ok(html.includes(text), text)
  // 원문 이름이 회사 합계 줄 뒤에 온다
  assert.ok(html.indexOf('뇌혈관질환진단담보') > html.indexOf('회사별'))
  // 긴 이름도 잘리지 않게 줄바꿈 허용
  assert.ok(html.includes('break-words'))
  assert.ok(!html.includes('truncate') && !html.includes('text-ellipsis'), '특약 이름은 말줄임으로 잘리지 않는다')
})

test('같은 칸에 묶인 특약이 여러 개면 전부 한 줄씩 — 기존·이후 칸 모두', () => {
  const html = renderModal({
    title: '일반암',
    explain: { kind: 'up', headline: '바꾸면 보장이 커집니다', big: '+2,000만원', pros: [], cons: [] },
    beforeText: '3,000만원',
    afterText: '5,000만원',
    companies: [
      {
        name: '삼성생명',
        value: '3,000만원',
        side: 'before',
        items: [
          { label: '일반암 진단비', amount: '1,000만원' },
          { label: '일반암진단비', amount: '2,000만원' }
        ]
      },
      {
        name: 'DB손해보험',
        value: '5,000만원',
        side: 'after',
        items: [
          { label: '일반암진단비(유사암제외)', amount: '3,000만원' },
          { label: '일반암진단비(갱신형)', amount: '2,000만원' }
        ]
      }
    ],
    onClose: () => {}
  })
  for (const text of ['일반암 진단비', '일반암진단비', '일반암진단비(유사암제외)', '일반암진단비(갱신형)', 'DB손해보험', '(이후)', '(기존)']) assert.ok(html.includes(text), text)
})

test('원본 특약 목록이 없으면 예전처럼 회사·금액만 보인다', () => {
  const html = renderModal({
    title: '뇌혈관 진단',
    explain,
    beforeText: '2,000만원',
    afterText: '',
    companies: [{ name: '현대해상', value: '2,000만원', side: 'before' }],
    onClose: () => {}
  })
  assert.ok(html.includes('현대해상'))
  assert.ok(html.includes('2,000만원'))
  assert.ok(!html.includes('<ul'), '특약 목록 없음')
})

test('더하지 않은 특약은 글자로도 구분하고, 긴 금액 설명은 이름 아래 줄로 내린다', () => {
  const limit = '외래 1회 20만원 한도, 처방조제 1건 5만원 한도'
  const html = renderModal({
    title: 'N대수술',
    explain,
    beforeText: '500만원',
    afterText: '',
    companies: [
      {
        name: 'KB손해보험',
        value: '500만원',
        side: 'before',
        note: '이 중 가장 큰 금액만 셉니다',
        items: [
          { label: '116대질병수술비Ⅰ', amount: '500만원' },
          { label: '116대질병수술비Ⅲ', amount: '100만원', off: true },
          { label: '실손의료비(통원)', amount: limit }
        ]
      }
    ],
    onClose: () => {}
  })
  assert.ok(html.includes('이 중 가장 큰 금액만 셉니다'))
  assert.equal(html.split('(안 더함)').length - 1, 1, '더하지 않은 특약에만')
  const li = html.split('<li').slice(1)
  assert.ok(li[0].includes('whitespace-nowrap') && li[0].includes('justify-between'), '짧은 금액은 이름 옆')
  assert.ok(li[2].includes(limit) && !li[2].includes('whitespace-nowrap') && !li[2].includes('justify-between'), '긴 설명은 아래 줄')
})
