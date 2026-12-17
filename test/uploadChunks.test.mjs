import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const outDir = path.resolve('node_modules/.cache/sj-test')
mkdirSync(outDir, { recursive: true })
const outfile = path.join(outDir, 'uploadChunks.mjs')
await build({ entryPoints: ['src/renderer/src/services/health-record/uploadChunks.ts'], bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent' })
const { mergeTreatRows } = await import(pathToFileURL(outfile).href)

test('진료 줄 합치기: 겹친 줄은 한 번, 최신순, 날짜 없는 줄 제외', () => {
  const a = [
    { resTreatStartDate: '20240105', resHospitalName: '가나의원', resDiseaseName: '위염', resTreatType: '외래' },
    { resTreatStartDate: '20240310', resHospitalName: '다라약국', resTreatType: '약국', resTotalDosingdays: 7 }
  ]
  const b = [
    { resTreatStartDate: '20240310', resHospitalName: '다라 약국', resTreatType: '약국', resTotalDosingdays: 7 },
    { resTreatStartDate: '20240310', resHospitalName: '다라약국', resTreatType: '약국', resTotalDosingdays: 14 },
    { resTreatStartDate: null, resHospitalName: '날짜없음' }
  ]
  const m = mergeTreatRows([a, b])
  assert.equal(m.length, 3)
  assert.equal(m[0].resTreatStartDate, '20240310')
  assert.equal(m[2].resHospitalName, '가나의원')
})
