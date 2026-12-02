import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const out = await build({ entryPoints: ['src/renderer/src/services/claim-finder/adapters.ts'], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.web.json', logLevel: 'silent' })
const dir = await mkdtemp(join(tmpdir(), 'sj-hua-')), file = join(dir, 'm.mjs')
await writeFile(file, out.outputFiles[0].text)
const m = await import(file)

// health-upload-extract 실제 응답 형태 (가짜 자료로 판독한 결과)
const aiResult = {
  resBasicTreatList: [
    { resTreatStartDate: '20261003', resHospitalName: '서울정형외과의원', resDiseaseName: '손목의 골절', resDiseaseCode: 'S62', resTreatType: '외래', resVisitDays: 1, resAdmissionDays: null, resDeductibleAmt: 23400 },
    { resTreatStartDate: '20261102', resHospitalName: '한국대학교병원', resDiseaseName: '급성 충수염', resDiseaseCode: 'K35', resTreatType: '입원', resVisitDays: null, resAdmissionDays: 5, resDeductibleAmt: 612000 }
  ],
  aiExtracted: true,
  documentKind: '공단진료내역',
  notes: ''
}

test('AI 판독 결과를 보험금 발굴이 조회 결과처럼 진료 이벤트로 읽는다', () => {
  const { events, warnings } = m.treatmentsFromHealthRecordResult(aiResult, { requestId: 'u1' })
  assert.equal(events.length, 2)
  assert.equal(warnings.length, 0)
  assert.equal(events[0].date, '20261003')
  assert.equal(events[0].diagnosisName, '손목의 골절')
  assert.equal(events[1].admissionDays, 5)
  assert.equal(events[1].inpatientVerified, false, '입원은 AI 판독만으로 확정하지 않는다')
})
