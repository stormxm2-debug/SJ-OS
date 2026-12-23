import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = await build({
  entryPoints: ['src/renderer/src/services/insurance-analysis-ai/firstConsultScripts.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  tsconfig: 'tsconfig.web.json',
  logLevel: 'silent'
})
const dir = await mkdtemp(join(tmpdir(), 'sj-first-consult-')), file = join(dir, 'm.mjs')
await writeFile(file, out.outputFiles[0].text)
const m = await import(file)

const gap = (over = {}) => ({ title: '보장 공백', severity: 'high', why: '', suggestion: '', ...over })
const cat = (category, adequacy, over = {}) => ({ category, current: '', adequacy, note: '', ...over })

test('공백이 없고 부족·미가입 카테고리도 없으면 카드가 없다', () => {
  assert.deepEqual(m.buildFirstConsultCards({ gaps: [], categories: [cat('암', 'sufficient'), cat('입원', 'partial')] }), [])
})

test('공백 담보마다 강력한 화법 · 부드러운 화법 · 위험 시나리오 · 보완 방향이 모두 채워진다', () => {
  const cards = m.buildFirstConsultCards({
    gaps: [
      gap({ title: '뇌혈관 진단비 미가입', severity: 'high', why: '뇌졸중 치료비·재활비', suggestion: '' }),
      gap({ title: '간병인 보장 부족', severity: 'medium', why: '', suggestion: '' })
    ],
    categories: []
  })
  assert.equal(cards.length, 2)
  for (const c of cards) {
    for (const k of ['headline', 'strong', 'soft', 'scenario', 'action']) {
      assert.ok(typeof c[k] === 'string' && c[k].trim().length > 10, `${c.title}.${k} 비어 있음`)
    }
    assert.equal(c.source, 'template')
  }
  const brain = cards.find((c) => c.categoryKey === 'brain')
  assert.ok(brain, '뇌혈관 → brain 템플릿')
  assert.match(brain.strong, /뇌졸중|뇌출혈|뇌혈관/)
  assert.match(brain.scenario, /뇌혈관 진단비 미가입/, '공백 제목이 시나리오 카드에 그대로 들어간다')
  const care = cards.find((c) => c.categoryKey === 'caregiving')
  assert.match(care.strong, /간병/)
  assert.match(care.scenario, /간병인/)
})

test('카테고리별 템플릿이 다르게 나온다 (암·심장·심근·후유장해·실손·배상·운전·골절·치아)', () => {
  const cases = [
    ['암 진단비 부족', 'cancer'],
    ['심근경색 진단비 미가입', 'heart'],
    ['후유장해 보장 부족', 'disability'],
    ['실손의료비 미가입', 'silson'],
    ['일상생활배상책임 미가입', 'liability'],
    ['운전자보험 미가입', 'driver'],
    ['골절·화상 진단비 부족', 'fracture'],
    ['치아 보철치료 미가입', 'dental'],
    ['질병 수술비 부족', 'surgery'],
    ['질병 입원일당 부족', 'inpatient'],
    ['사망보장 미가입', 'death']
  ]
  const seen = new Set()
  for (const [title, key] of cases) {
    assert.equal(m.matchConsultTemplate(title).key, key, title)
    seen.add(key)
  }
  assert.equal(seen.size, cases.length, '카테고리마다 다른 화법')
})

test('어느 카테고리에도 안 맞는 공백은 제목을 살린 기본 템플릿을 쓴다', () => {
  const cards = m.buildFirstConsultCards({ gaps: [gap({ title: '시니어 특화 보장 부족', severity: 'low' })], categories: [] })
  assert.equal(cards.length, 1)
  assert.equal(cards[0].categoryKey, 'generic')
  assert.match(cards[0].strong, /시니어 특화 보장 부족/)
  assert.match(cards[0].scenario, /시니어 특화 보장 부족/)
})

test('AI 엣지함수가 scripts 를 주면 그 문장을 우선 사용한다', () => {
  const cards = m.buildFirstConsultCards({
    gaps: [
      gap({
        title: '뇌혈관 진단비 미가입',
        scripts: { headline: 'AI 제목', strong: 'AI 강력 화법', soft: 'AI 부드러운 화법', scenario: 'AI 시나리오', action: 'AI 보완 방향' }
      })
    ],
    categories: []
  })
  assert.equal(cards[0].source, 'ai')
  assert.equal(cards[0].headline, 'AI 제목')
  assert.equal(cards[0].strong, 'AI 강력 화법')
  assert.equal(cards[0].soft, 'AI 부드러운 화법')
  assert.equal(cards[0].scenario, 'AI 시나리오')
  assert.equal(cards[0].action, 'AI 보완 방향')
})

test('AI scripts 가 일부만 오거나 비어 있으면 없는 필드만 템플릿으로 채운다', () => {
  const cards = m.buildFirstConsultCards({
    gaps: [gap({ title: '뇌혈관 진단비 미가입', scripts: { strong: 'AI 강력 화법', soft: '  ' } })],
    categories: []
  })
  assert.equal(cards[0].strong, 'AI 강력 화법')
  assert.ok(cards[0].soft.length > 10)
  assert.ok(cards[0].scenario.length > 10)
  assert.equal(cards[0].source, 'ai')
})

test('공백에 없는 부족/미가입 카테고리는 카테고리 카드로 추가하고, 공백이 이미 다룬 카테고리는 건너뛴다', () => {
  const cards = m.buildFirstConsultCards({
    gaps: [gap({ title: '뇌혈관 진단비 미가입', severity: 'high' })],
    categories: [
      cat('진단비', 'insufficient'), // 공백 설명이 진단비를 이미 다룸 → 건너뜀
      cat('실손', 'none'), // 공백에 없음 → 추가
      cat('암', 'partial') // 충분에 가까움 → 제외
    ]
  })
  const keys = cards.map((c) => c.categoryKey)
  assert.ok(keys.includes('brain'))
  assert.ok(keys.includes('silson'))
  assert.ok(!keys.some((k) => k === 'cancer'), 'partial 은 카드 없음')
  const silson = cards.find((c) => c.categoryKey === 'silson')
  assert.equal(silson.title, '실손 미가입')
  assert.equal(silson.severity, 'high')
  assert.equal(cards.filter((c) => c.title.includes('진단비 부족')).length, 0, '진단비 넓은 카테고리 중복 카드 없음')
})

test('카드 순서는 심각도 높은 순', () => {
  const cards = m.buildFirstConsultCards({
    gaps: [
      gap({ title: '치아 보철치료 미가입', severity: 'low' }),
      gap({ title: '간병인 보장 부족', severity: 'high' }),
      gap({ title: '수술비 부족', severity: 'medium' })
    ],
    categories: [cat('실손', 'none')]
  })
  const sev = cards.map((c) => c.severity)
  const rank = { high: 0, medium: 1, low: 2 }
  for (let i = 1; i < sev.length; i += 1) assert.ok(rank[sev[i - 1]] <= rank[sev[i]], '심각도 내림차순')
  assert.equal(cards[0].categoryKey, 'caregiving')
  assert.equal(cards[cards.length - 1].categoryKey, 'dental')
})

test('riskSummary 는 제목과 시나리오를 함께 준다', () => {
  const [c] = m.buildFirstConsultCards({ gaps: [gap({ title: '뇌혈관 진단비 미가입' })], categories: [] })
  const s = m.riskSummary(c)
  assert.ok(s.includes('뇌혈관 진단비 미가입'))
  assert.ok(s.includes(c.scenario))
})
