/**
 * 청구비서 '보장별 한눈에' — 담보를 보장 종류로 묶기.
 * 실행: node --test test/claimBenefitGroups.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const out = await build({ entryPoints: ['src/renderer/src/services/insurance-claim/claimBenefitGroups.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' })
const dir = await mkdtemp(join(tmpdir(), 'sj-benefit-'))
const file = join(dir, 'm.mjs')
await writeFile(file, out.outputFiles[0].text)
const m = await import(pathToFileURL(file).href)

test('담보 이름으로 보장 종류를 가른다', () => {
  const k = m.benefitKindOf
  assert.equal(k('질병입원일당(1-180일)'), '입원비')
  assert.equal(k('암직접치료입원일당'), '입원비')
  assert.equal(k('질병수술비(1~5종) 2종'), '수술비')
  assert.equal(k('암수술비'), '수술비')
  assert.equal(k('상해입원의료비(실손)'), '실손의료비')
  assert.equal(k('질병통원의료비'), '실손의료비')
  assert.equal(k('간병인사용일당'), '간병')
  assert.equal(k('유사암진단비'), '진단비')
  assert.equal(k('뇌졸중진단비'), '진단비')
  assert.equal(k('표적항암약물허가치료비'), '치료비')
  assert.equal(k('골절진단비'), '골절·화상')
  assert.equal(k('상해후유장해'), '후유장해')
  assert.equal(k('응급실내원비'), '기타')
})

test('종류별로 묶고 회사·금액을 모은다 — 확실과 청구해 볼 만함은 따로 더한다', () => {
  const g = m.groupByBenefit([
    { name: 'DB손해보험', items: [{ coverage: '질병입원일당', amount: 150000, calc: '3만원×5일', tier: 'sure' }, { coverage: '질병수술비 2종', amount: 500000 }] },
    { name: '현대해상', items: [{ coverage: '질병입원일당', amount: 100000, tier: 'sure' }, { coverage: '유사암진단비', amount: 2000000, tier: 'arguable' }] },
    { name: '메리츠화재', items: [{ coverage: '종합병원입원일당', amount: 0, tier: 'sure' }, { coverage: '질병입원일당', amount: 50000, tier: 'arguable' }] }
  ])
  assert.deepEqual(g.map((x) => x.kind), ['진단비', '수술비', '입원비'])
  const hosp = g.find((x) => x.kind === '입원비')
  assert.deepEqual(hosp.companies, ['DB손해보험', '현대해상', '메리츠화재'])
  assert.equal(hosp.sure, 250000)
  assert.equal(hosp.arguable, 50000)
  assert.deepEqual(hosp.lines.map((l) => [l.company, l.amount, l.tier]), [['DB손해보험', 150000, 'sure'], ['현대해상', 100000, 'sure'], ['메리츠화재', 0, 'sure'], ['메리츠화재', 50000, 'arguable']])
  assert.equal(g.find((x) => x.kind === '진단비').arguable, 2000000)
})

test('고객 안내문 — 보장별로 회사·금액, 확실 합계와 추가 청구 최대를 나눠 적는다', () => {
  const msg = m.buildBenefitMessage(
    {
      companies: [
        { name: 'DB손해보험', items: [{ coverage: '질병입원일당', amount: 150000, tier: 'sure' }, { coverage: '유사암진단비', amount: 2000000, tier: 'arguable' }] },
        { name: '현대해상', items: [{ coverage: '질병입원일당', amount: 100000, tier: 'sure' }] }
      ],
      neededDocs: ['진단서', '입퇴원확인서']
    },
    '홍길동'
  )
  assert.ok(msg.startsWith('안녕하세요, 홍길동님.'))
  assert.ok(msg.includes('[입원비] 2곳 · 250,000원'))
  assert.ok(msg.includes(' ① DB손해보험 (질병입원일당) 150,000원'))
  assert.ok(msg.includes(' ② 현대해상 (질병입원일당) 100,000원'))
  assert.ok(msg.includes('[진단비] 추가로 청구해 볼 수 있음 · 최대 2,000,000원'))
  assert.ok(msg.includes('■ 확실히 받으실 금액: 합계 250,000원'))
  assert.ok(msg.includes('■ 추가로 청구해 볼 수 있는 금액: 최대 2,000,000원'))
  assert.ok(msg.includes('준비하실 서류: 진단서, 입퇴원확인서'))
  assert.ok(m.buildBenefitMessage({ companies: [] }).startsWith('안녕하세요, 고객님.'))
  assert.ok(!msg.includes('면책') && !msg.includes('고지'))
})
