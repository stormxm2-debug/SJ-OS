// 만 14세 미만 동의서 — 칸 배치가 어른 동의서와 같을 때만 서명을 찍는지
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { PDFDocument } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'

const root = resolve(import.meta.dirname, '..')
const work = await mkdtemp(join(root, 'node_modules', '.kb-layout-'))
test.after(() => rm(work, { recursive: true, force: true }))
await build({
  entryPoints: [join(root, 'workers/kb-automation/src/consentLayout.ts')],
  outfile: join(work, 'consentLayout.mjs'), bundle: true, format: 'esm', platform: 'node', logLevel: 'silent'
})
const { checkConsentLayout, checkChildConsentLayout } = await import(join(work, 'consentLayout.mjs'))
const fontBytes = await readFile(join(root, 'src/renderer/src/assets/fonts/NanumGothic-Regular.ttf'))

const slots = [
  { page: 0, kind: 'check', yf: 0.35 },
  { page: 1, kind: 'text', yf: 0.6 },
  { page: 1, kind: 'signature', yf: 0.7, heightF: 0.08 }
]
async function pdf(lines, pages = 2) {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const font = await doc.embedFont(fontBytes, { subset: true })
  for (let p = 0; p < pages; p += 1) {
    const page = doc.addPage([595, 842])
    for (const [n, x, y, text] of lines) if (n === p) page.drawText(text, { x: x * 595, y: (1 - y) * 842, size: 9, font })
  }
  return doc.save()
}
const form = (name, signer = '동의자 본인 (서명)') => [
  [0, 0.1, 0.35, '개인정보 수집에 관한 사항'],
  [0, 0.8, 0.35, '동의함'],
  [1, 0.35, 0.6, '20'], [1, 0.45, 0.6, '년'], [1, 0.53, 0.6, '월'], [1, 0.62, 0.6, '일'],
  [1, 0.1, 0.73, signer], [1, 0.3, 0.73, name], [1, 0.1, 0.9, '문의 1544-0000']
]

test('칸 배치가 같으면 통과하고, 서명 칸이 다르거나 못 읽으면 막는다', async () => {
  const outDir = join(work, 'out')
  await mkdir(outDir)
  const rawPath = join(work, 'raw.pdf')
  const check = async (bytes) => {
    await writeFile(rawPath, bytes)
    return checkConsentLayout({ rawPath, outDir, insurerName: 'KB손해보험', slots })
  }
  assert.match((await check(await pdf(form('김아이'))))[0], /견줄 어른 동의서가 없음/)

  // 어른 동의서에는 우리가 찍은 작성일 숫자가 더 있다
  await writeFile(join(outDir, 'KB손해보험고객등록동의서_홍길동_20270102_140000.pdf'), await pdf([...form('홍길동'), [1, 0.4, 0.6, '27'], [1, 0.5, 0.6, '01']]))
  assert.deepEqual(await check(await pdf(form('김아이'))), [], '고객 이름과 작성일만 다르면 같은 양식')
  assert.match((await check(await pdf(form('김아이', '법정대리인 (서명)')))).join(), /법정대리인/, '같은 자리라도 서명할 사람이 다르면 다른 양식')
  assert.match((await check(await pdf([...form('김아이'), [1, 0.1, 0.76, '법정대리인 성명']]))).join(), /새 글자 .*법정대리인성명/)
  assert.match((await check(await pdf(form('김아이').map(([p, x, y, t]) => [p, x, p ? y + 0.05 : y, t])))).join(), /글자/)
  assert.match((await check(await pdf(form('김아이'), 3))).join(), /쪽수 2→3/)
  assert.match((await check(await pdf([]))).join(), /서명 칸 글자를 읽지 못함/, '그림으로만 된 PDF')
  assert.match((await check(Buffer.from('깨진 파일'))).join(), /읽지 못함/)
})

test('아이 동의서 — 본인 칸에 [법정대리인란에 서명]이 있고 나머지가 어른 것과 같을 때만 통과한다', async () => {
  const outDir = join(work, 'child')
  await mkdir(outDir)
  const rawPath = join(work, 'child.pdf')
  const check = async (lines) => {
    await writeFile(rawPath, await pdf(lines))
    return checkChildConsentLayout({ rawPath, outDir, insurerName: 'KB손해보험', slots })
  }
  const child = [...form('김아이'), [1, 0.5, 0.74, '법정대리인란에 서명']]
  await writeFile(join(outDir, 'KB손해보험고객등록동의서_홍길동_20270102_140000.pdf'), await pdf(form('홍길동')))
  assert.deepEqual(await check(child), [])
  // 첫째 아이 동의서를 보낸 뒤 둘째 — 견주는 상대는 여전히 어른 동의서다
  await writeFile(join(outDir, 'KB손해보험고객등록동의서_김첫째_20270102_190000.pdf'), await pdf([...child, [1, 0.5, 0.79, '김부모']]))
  assert.deepEqual(await check(child), [])
  assert.match((await check(form('김아이'))).join(), /법정대리인란에 서명.*찾지 못함/, '어른과 똑같은 양식이면 부모 서명을 찍지 않는다')
  assert.match((await check([...child, [1, 0.1, 0.78, '제3의 서명']])).join(), /제3의서명/)
})
