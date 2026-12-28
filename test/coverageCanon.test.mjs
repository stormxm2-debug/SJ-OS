/**
 * 담보 이름 표준화 — 회사마다 다른 특약 이름을 같은 담보로 묶는지.
 * 실행: node --test test/coverageCanon.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const out = await build({ entryPoints: [resolve('src/renderer/src/services/commercial/coverageCanon.ts')], bundle: true, format: 'esm', write: false, platform: 'node', logLevel: 'silent' })
const dir = resolve('node_modules/.cache/sj-test')
await mkdir(dir, { recursive: true })
const file = join(dir, `coverageCanon-${process.pid}.mjs`)
await writeFile(file, out.outputFiles[0].text, 'utf8')
const { canonCoverage, cleanCoverageLabel } = await import(file)
await rm(file, { force: true })

const name = (cat, label) => canonCoverage(cat, label)?.name ?? null

test('갱신형·간편가입 꼬리말은 지우고 같은 담보로', () => {
  assert.equal(name('암진단', '일반암'), '일반암 진단')
  assert.equal(name('암진단', '[갱신형]암진단비(유사암제외)(통합간편가입형)(갱신형_20년)'), '일반암 진단')
  assert.equal(name('유사암', '[갱신형]유사암진단비(통합간편가입형)(갱신형_20년)'), '유사암 진단')
  assert.equal(name('유사암', '유사암'), '유사암 진단')
  assert.equal(name('뇌혈관진단', '[갱신형]뇌혈관질환진단비Ⅱ(통합간편가입형)(갱신형_20년)'), '뇌혈관질환 진단')
  assert.equal(name('뇌혈관진단', '뇌혈관질환'), '뇌혈관질환 진단')
  assert.equal(name('사망', '일반상해사망(간편가입)(갱신형)'), '상해사망')
  assert.equal(name('사망', '상해사망'), '상해사망')
  assert.equal(cleanCoverageLabel('[갱신형]표적항암약물허가치료비Ⅱ(통합간편가입형)(갱신형_10년)'), '표적항암약물허가치료비')
})

test('후유장해: 상해·질병 각각 3%이상80%미만 / 80%이상, 교통 구분', () => {
  assert.equal(name('후유장해', '상해후유장해(3-100%)'), '상해후유장해(3~80%미만)')
  assert.equal(name('후유장해', '상해80%미만후유장해'), '상해후유장해(3~80%미만)')
  assert.equal(name('후유장해', '질병후유장해(3%이상80%미만)'), '질병후유장해(3~80%미만)')
  // 80%이상·교통상해는 뺀다
  assert.equal(name('후유장해', '일반상해80%이상후유장해(통합간편가입)'), null)
  assert.equal(name('후유장해', '보통약관(상해80%이상후유장해)(간편)'), null)
  assert.equal(name('후유장해', '질병80%이상후유장해'), null)
  assert.equal(name('후유장해', '교통상해50%이상후유장해(최초1회한)'), null)
})

test('항암치료: 방사선 / 약물 / 표적·면역 / 중입자·양성자', () => {
  assert.equal(name('항암치료', '[갱신형]항암방사선약물치료비(통합간편가입형)(갱신형_20년)'), '항암방사선 치료')
  assert.equal(name('항암치료', '[갱신형]항암세기조절방사선치료비Ⅱ(통합간편가입형)(갱신형_10년)'), '항암방사선 치료')
  assert.equal(name('항암치료', '[갱신형]항암호르몬약물허가치료비(기타피부암·갑상선암외 암)(통합간편가입형)'), '항암약물 치료')
  assert.equal(name('항암치료', '항암약물치료비'), '항암약물 치료')
  assert.equal(name('항암치료', '[갱신형]표적항암약물허가치료비Ⅱ(통합간편가입형)(갱신형_10년)'), '표적·면역 항암치료')
  assert.equal(name('항암치료', '면역항암약물허가치료비'), '표적·면역 항암치료')
  assert.equal(name('항암치료', '[갱신형]항암중입자방사선치료비(통합간편가입형)(갱신형_10년)'), '중입자·양성자 치료')
  assert.equal(name('항암치료', '[갱신형]항암양성자방사선치료비Ⅱ(통합간편가입형)(갱신형_10년)'), '중입자·양성자 치료')
})

test('고액암은 숨기고, 납입면제는 맨 아래 납입면제 칸으로', () => {
  assert.equal(name('암진단', '고액암진단비'), null)
  const w = canonCoverage('유사암', '보험료납입지원(유사암진단)(간편가입)(갱신형)')
  assert.equal(w.group, '납입면제')
  assert.equal(w.bottom, true)
  assert.equal(canonCoverage('기타', '보험료납입면제(암·뇌·심)').group, '납입면제')
})

test('뇌혈관 > 뇌졸중 > 뇌출혈, 허혈성 > 급성심근경색 순서', () => {
  const o = (cat, l) => canonCoverage(cat, l).order
  assert.ok(o('뇌혈관진단', '뇌혈관질환진단비') < o('뇌혈관진단', '뇌졸중진단비'))
  assert.ok(o('뇌혈관진단', '뇌졸중진단비') < o('뇌혈관진단', '뇌출혈진단비'))
  assert.ok(o('심장진단', '허혈성심장질환진단비') < o('심장진단', '급성심근경색진단비'))
})

test('입원비: 간병인(상해·질병 각각)·통합간호간병·상해·질병만, 실손 의료비는 실손으로', () => {
  assert.equal(name('입원비', '간병인사용일당(요양병원제외)'), '간병인사용 일당')
  assert.equal(name('입원비', '상해간병인사용일당'), '간병인사용 일당(상해)')
  assert.equal(name('입원비', '질병간병인사용입원일당(1-180일)'), '간병인사용 일당(질병)')
  assert.equal(name('입원비', '질병입원의료비(실손)'), '실손의료비')
  assert.equal(name('입원비', '상해입원형 실손의료비'), '실손의료비')
  assert.equal(name('입원비', '통합간호간병서비스사용일당'), '통합간호간병')
  // 삼성 '간호·간병통합서비스' 가운데점 — 일반 입원일당으로 새지 않고 통합간호간병, 질병/상해는 나눈 칸으로
  assert.equal(name('입원비', '[건강](체증형)질병 입원 간호·간병통합서비스 사용일당(1일이상)'), '통합간호간병(질병)')
  assert.equal(name('입원비', '[건강](체증형)상해 입원 간호·간병통합서비스 사용일당(1일이상)'), '통합간호간병(상해)')
  assert.equal(name('입원비', '간호간병통합서비스 상해질병입원일당(1-180일)'), '통합간호간병')
  // 181일 이상 통합간호간병은 1~180일 합계에서 뺀다
  assert.equal(name('입원비', '간호간병통합서비스 질병입원일당(요양/정신/한방병원제외,181일이상)(간편'), null)
  assert.equal(name('입원비', '[건강]상해입원간호간병통합서비스사용일당(181일이상,요양/정신/한방제외)'), null)
  // '요양병원제외'가 붙은 통합간호간병은 살리고, '간호간병통합서비스 제외'는 간병인 쪽으로
  assert.equal(name('입원비', '간호간병통합서비스입원생활비(요양병원제외,연간180일한도)(간편)'), '통합간호간병')
  assert.equal(name('입원비', '상해입원일당(1일이상)'), '상해입원 일당')
  assert.equal(name('입원비', '질병입원일당(1-180일)'), '질병입원 일당')
  assert.equal(name('입원비', '중환자실입원일당'), '중환자실 입원일당')
})

test('수술비 1~5종은 종별로 1종이 위, 깨진 판독은 숨김', () => {
  const c5 = canonCoverage('수술비', '질병1~5종수술비Ⅱ(매회지급)(간편가입)(갱신형)_5종')
  const c1 = canonCoverage('수술비', '질병1~5종수술비Ⅱ(매회지급)(간편가입)(갱신형)_1종')
  assert.equal(c5.name, '질병수술 5종')
  assert.equal(c1.name, '질병수술 1종')
  assert.ok(c1.order < c5.order)
  assert.equal(name('수술비', '상해1~5종수술비(매회지급)(간편가입)(갱신형)_3종'), '상해수술 3종')
  assert.equal(name('수술비', '(1-30 )( )'), null)
  assert.equal(name('수술비', '(2-3 )(1-30 )( )'), null)
  assert.equal(name('사망', '()'), null)
})

test('운전자: 벌금·교통사고처리지원금·변호사·자동차사고부상으로 묶기', () => {
  assert.equal(name('운전자', '자동차사고벌금(대인)(2천만원한도)'), '벌금(대인)')
  assert.equal(name('운전자', '운전자벌금(대물)'), '벌금(대물)')
  assert.equal(name('운전자', '교통사고처리지원금(중상해포함)'), '교통사고처리지원금')
  assert.equal(name('운전자', '자동차사고변호사선임비용'), '변호사선임비용')
  assert.equal(name('운전자', '자동차사고부상치료비(1-14급)'), '자동차사고부상')
  assert.equal(name('운전자', '자동차사고부상위로금(11급)'), '자동차사고부상 11급')
  assert.equal(name('상해골절', '골절수술비'), '골절 수술비')
  assert.equal(name('상해골절', '깁스치료비'), '깁스 치료비')
  assert.equal(name('상해골절', '골절진단비(치아파절제외)'), '골절 진단비')
  assert.equal(name('상해골절', '중증화상진단비'), '화상 진단비')
  assert.equal(name('배상책임', '가족일상생활중배상책임'), '일상배상책임')
  assert.equal(name('수술비', '64대질병수술비'), 'N대수술')
})

test('간병인 사용일당: 요양병원용은 숨기고(합치지 않음), 요양병원 제외·일반은 그대로, 간호간병통합용은 통합간호간병으로', () => {
  assert.equal(name('입원비', '간병인사용일당(요양병원)'), null)
  assert.equal(name('입원비', '질병 요양병원 간병인사용일당(1-180일)'), null)
  assert.equal(name('입원비', '간병인사용 상해입원일당(요양병원)'), null)
  assert.equal(name('입원비', '간병인사용일당(요양병원 제외)'), '간병인사용 일당')
  assert.equal(name('입원비', '간병인사용 질병입원일당(요양병원 및 간호간병통합서비스 제외)'), '간병인사용 일당(질병)')
  assert.equal(name('입원비', '간병인사용일당'), '간병인사용 일당')
  assert.equal(name('입원비', '간병인사용일당(간호간병통합서비스)'), '통합간호간병')
})

test('입원일당: 1인실·2~3인실(상급병실)·중환자실·종합병원은 따로 (2026-12-22 신정원 계약리스트 기준)', () => {
  assert.equal(name('입원비', '질병 1인실 입원일당(1-30일)'), '1인실 입원일당')
  assert.equal(name('입원비', '상해입원일당(1인실)'), '1인실 입원일당')
  assert.equal(name('입원비', '상급종합병원 1인실 입원일당'), '1인실 입원일당')
  assert.equal(name('입원비', '질병 2~3인실 입원일당'), '상급병실 입원일당')
  assert.equal(name('입원비', '상급병실료차액 입원일당'), '상급병실 입원일당')
  assert.equal(name('입원비', '종합병원 1~3인실 입원일당'), '상급병실 입원일당')
  assert.equal(name('입원비', '질병 중환자실 입원일당'), '중환자실 입원일당')
  assert.equal(name('입원비', '상급종합병원 질병입원일당'), '종합병원 입원일당')
  assert.equal(name('입원비', '종합병원 상해입원일당'), '종합병원 입원일당')
  assert.equal(name('입원비', '질병입원일당(1-180일)'), '질병입원 일당')
  assert.equal(name('입원비', '상해입원일당(1일이상)'), '상해입원 일당')
  // 양식에 없는 그 밖의 입원 담보도 숨기지 않고 제 이름으로
  assert.equal(name('입원비', '입원일당(1-180일)'), '입원일당(1-180일)')
})

test('간병인: 입원지원금·181일 이상·요양병원 빼기, 잘린 "(요양병원 제"는 일반, 종합병원 추가는 따로', () => {
  assert.equal(name('입원비', '간병인사용 상해입원지원금(요양병원제외)(간병인비용 연간 2천만원 이상)('), null)
  assert.equal(name('입원비', '간병인사용 상해입원일당Ⅱ(요양/정신/한방병원제외, 181일이상)(간편가입)'), null)
  assert.equal(name('입원비', '간병인사용 질병입원일당(요양병원)(1일이상180일한도)'), null)
  assert.equal(name('입원비', '[건강](체증형)질병 입원 간병인 사용일당(1일이상(8시간이상))(요양병원 제'), '간병인사용 일당(질병)')
  assert.equal(name('입원비', '상급종합병원 간병인사용 상해입원일당Ⅱ(1-180일)(간편가입)'), '간병인사용 일당(상급종합병원 추가·상해)')
  assert.equal(name('입원비', '종합병원 간병인사용 상해입원일당Ⅱ(1-180일)(간편가입)'), '간병인사용 일당(종합병원 추가·상해)')
})

test('교통상해사망·상해 뇌출혈은 일반 사망·뇌출혈과 따로', () => {
  assert.equal(name('사망', '교통상해사망'), '교통상해사망')
  assert.equal(name('뇌혈관진단', '주요상해뇌출혈진단비'), '상해 뇌출혈·뇌손상 진단')
  assert.equal(name('뇌혈관진단', '외부충격으로인한뇌손상진단비'), '상해 뇌출혈·뇌손상 진단')
  assert.equal(name('뇌혈관진단', '뇌출혈진단비(간편)'), '뇌출혈 진단')
})

test('일반 질병수술비 — 부인과·여성특정·특정·질병종수술비는 한 칸에 합치지 않는다 (2026-12-28 오창연 지점장 피드백)', () => {
  // 일반 질병수술비만 '질병 수술' 칸으로
  assert.equal(name('수술비', '질병수술비(매회지급)(갱신형)'), '질병 수술')
  assert.equal(name('수술비', '[갱신형]질병수술비Ⅱ(갱신형_20년)'), '질병 수술')
  assert.equal(name('수술비', '질병수술비(동일질병당1회지급)(갱신형)'), '질병 수술')
  assert.equal(name('수술비', '질병수술비(특정질병제외)'), '질병 수술', '빼는 말만 붙은 것은 일반 질병수술비')
  // 보장 대상을 좁힌 세부·특정·제한형은 자기 이름으로 따로
  assert.equal(name('수술비', '부인과질병수술비'), '부인과질병수술비')
  assert.equal(name('수술비', '부인과질병수술비(갱신형)'), '부인과질병수술비')
  assert.equal(name('수술비', '여성특정질병수술비'), '여성특정질병수술비')
  assert.equal(name('수술비', '특정질병수술비(갱신형)'), '특정질병수술비')
  assert.equal(name('수술비', '갑상선질병수술비'), '갑상선질병수술비')
  // N대 질병수술비는 'N대수술', 질병 1~5종(종수술비)은 질병수술(1~5종) — 일반 '질병 수술'이 아니다
  assert.equal(name('수술비', '116대질병수술비Ⅲ(감액없음)(맞춤고지)(갱신형)'), 'N대수술')
  assert.equal(name('수술비', '질병종수술비(1~5종)'), '질병수술(1~5종)')
  assert.notEqual(name('수술비', '질병종수술비(1~5종)'), '질병 수술')
  // 상해 쪽은 그대로
  assert.equal(name('수술비', '상해수술비(동일사고당1회지급)(갱신형)'), '상해 수술')
})
