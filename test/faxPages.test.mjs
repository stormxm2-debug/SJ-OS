import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const out = await build({ entryPoints: ['src/renderer/src/services/insurance-claim/faxPages.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' })
const dir = await mkdtemp(join(tmpdir(), 'sj-fax-')), file = join(dir, 'm.mjs')
await writeFile(file, out.outputFiles[0].text)
const mod = await import(file)

const enc = (s) => new TextEncoder().encode(s)

test('PDF 페이지 트리 /Count 로 장수 계산 (아웃라인 /Count 무시)', () => {
  const pdf = '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R /Outlines 9 0 R >> endobj\n' +
    '2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >> endobj\n' +
    '3 0 obj << /Type /Page /Parent 2 0 R >> endobj\n4 0 obj << /Type /Page >> endobj\n5 0 obj << /Type /Page >> endobj\n' +
    '9 0 obj << /Type /Outlines /Count 12 >> endobj\n%%EOF'
  assert.equal(mod.countPdfPages(enc(pdf)), 3)
})

test('/Count 없으면 /Type /Page 개수, 그것도 없으면 1장', () => {
  assert.equal(mod.countPdfPages(enc('3 0 obj << /Type /Page >> endobj 4 0 obj << /Type/Page >> endobj')), 2)
  assert.equal(mod.countPdfPages(enc('garbage')), 1)
})

test('요금 = 장수 × 110원', () => {
  assert.equal(mod.faxCost(5), 550)
  assert.equal(mod.formatWon(5170), '5,170원')
})
