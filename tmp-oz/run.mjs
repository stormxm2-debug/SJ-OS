// 임시 시험(병합 전에 지움): 실제 윈도우 + 실제 PowerShell 에서 가짜 뷰어를 상대로 자동 저장을 돌린다. 고객 정보 없음.
import { build } from 'esbuild'
import { spawn, execSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
const root = resolve('.'), work = resolve('tmp-oz/저장 폴더')
mkdirSync(work, { recursive: true })
await build({ entryPoints: ['workers/kb-automation/src/ozAutoSave.ts'], bundle: true, platform: 'node', format: 'cjs', outfile: 'workers/kb-automation/dist/oz.cjs' })
const { startOzAutoSave } = (await import(pathToFileURL(resolve('workers/kb-automation/dist/oz.cjs')).href)).default
const nap = (ms) => new Promise((r) => setTimeout(r, ms))
const S = {
  normal: { v: [[]], ok: true, closed: true },
  'old-left-open': { old: [['tag=old']], v: [[]], ok: true, closed: true },
  'saved-popup': { v: [['popup']], ok: true, closed: true },
  loading: { v: [['loading']], ok: true, closed: true },
  'slow-write': { v: [['slow']], ok: true, closed: true },
  'other-app-front': { v: [[], ['other', 'tag=other']], ok: true, closed: true },
  'excel-format': { v: [['xls']], fail: /PDF 형식을 고르지/, log: /저장 창의 목록: \[엑셀 File/ },
  'ozd-default': { v: [['ozd']], ok: true, closed: true },
  'late-list': { v: [['late']], ok: true, closed: true },
  'unreadable-pdf': { v: [['od']], ok: true, closed: true },
  'unreadable-other': { v: [['odx']], fail: /저장된 파일이 PDF 가 아닙니다/ },
  'no-shortcut': { v: [['noacc']], fail: /\[저장\] 창이 열리지/ },
  'close-question': { v: [['confirm']], ok: true, closed: false }
}
let bad = 0
for (const [name, s] of Object.entries(S)) {
  const log = join(work, 'viewer.log')
  rmSync(log, { force: true })
  const kids = []
  const view = (o) => kids.push(spawn(resolve('tmp-oz/viewer.exe'), o, { cwd: work, stdio: 'ignore' }))
  for (const o of s.old ?? []) view(o)
  if (s.old) await nap(1500)
  const pdf = join(work, name + '.pdf'), lines = []
  const logger = { info: (m) => lines.push(m), warn: (m) => lines.push(m) }
  const t0 = Date.now()
  const auto = await startOzAutoSave({ targetPath: pdf, waitMs: 60000, logger })
  const ready = Date.now() - t0
  let closed = null, failure = null, whole = false
  if (auto) {
    for (const o of s.v) { view([...o, 'tag=' + (o.includes('other') ? 'other' : 'new')]); await nap(1200) }
    const end = Date.now() + 60000
    while (Date.now() < end && !failure && !whole) {
      await nap(300)
      failure = auto.failure()
      try { whole = existsSync(pdf) && readFileSync(pdf, 'latin1').includes('%%EOF') } catch {}
    }
    closed = await auto.finish()
  }
  await nap(400)
  const L = existsSync(log) ? readFileSync(log, 'utf8').trim().split(/\r?\n/) : []
  const touched = L.some((l) => /^(old|other) .*(ctrl|closed)/.test(l))
  const pass = !!auto && !touched && (!s.log || s.log.test(lines.join('\n'))) && (s.ok ? whole && !failure && closed === s.closed : !whole && s.fail.test(failure ?? ''))
  if (!pass) bad++
  console.log(pass ? 'PASS' : 'FAIL', name, `ready=${ready}ms total=${Date.now() - t0}ms whole=${whole} closed=${closed} failure=${failure}`, L.join(', '), lines.join(' / '))
  for (const k of kids) try { execSync(`taskkill /F /PID ${k.pid}`, { stdio: 'ignore' }) } catch {}
  await nap(400)
}
// 워커가 꺼지면 도구도 남지 않는지
const c = spawn(process.execPath, ['-e', `require(${JSON.stringify(resolve('workers/kb-automation/dist/oz.cjs'))}).startOzAutoSave({targetPath:${JSON.stringify(join(work, 'orphan.pdf'))},waitMs:60000,logger:{info(){},warn(m){console.log(m)}}}).then(a=>{console.log(a?'up':'none')});setInterval(()=>{},1000)`], { stdio: ['ignore', 'pipe', 'inherit'] })
await new Promise((r) => c.stdout.once('data', r))
const count = () => Number(execSync('powershell -NoProfile -Command "@(Get-CimInstance Win32_Process -Filter \\"Name=\'powershell.exe\'\\" | Where-Object { $_.CommandLine -like \'*oz-save.ps1*\' -and $_.ProcessId -ne $PID -and $_.CommandLine -notlike \'*Get-CimInstance*\' }).Count"').toString().trim())
const up = count()
execSync(`taskkill /F /PID ${c.pid}`)
await nap(2500)
const left = count()
console.log(up === 1 && left === 0 ? 'PASS' : 'FAIL', 'worker-killed', { up, left })
if (!(up === 1 && left === 0)) bad++
console.log(bad ? `${bad} failed` : 'ALL PASS')
process.exit(bad ? 1 : 0)
