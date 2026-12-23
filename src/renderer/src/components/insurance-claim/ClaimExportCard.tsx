import { useMemo, useState, type ReactNode } from 'react'
import { AlertTriangle, ArrowLeft, Check, Copy, FileDown, FileSignature, Loader2 } from 'lucide-react'
import { copyText } from '@renderer/services/share/clipboard'
import { downloadClaimForm, type InsurerClaimForm } from '@renderer/services/insurance-claim/claimFormLibrary'
import { buildClaimFormValues, buildFilledClaimFormPdf, findClaimForm } from '@renderer/services/insurance-claim/claimFormFill'
import { buildInsurerFaxMap, findInsurerFax, noFixedFaxNote, type InsurerFax } from '@renderer/services/insurance-claim/claimFaxService'
import {
  buildClaimPdfFilename,
  downloadClaimPdf,
  mergeClaimDocuments,
  saveClaimPdf,
  type ClaimPdfInput
} from '@renderer/services/insurance-claim/claimPdfBundle'
import {
  claimDraftFromWorkspace,
  selectFaxableClaimFiles,
  setClaimConsentChecked,
  setClaimSignatureDataUrl,
  useClaimWorkspace
} from '@renderer/services/insurance-claim/claimWorkspaceStore'
import { buildInsurerPickerGroups, type InsurerPickerItem } from '@shared/insurance/insurerCategory'
import { normalizeInsurerName } from '@shared/insurance/insurerName'
import { ClaimStepHeading } from './ClaimStepBar'
import SignaturePad from './SignaturePad'

/**
 * Step 4 — 동의 체크 · 서명 · 최종 PDF 통합 카드.
 *
 * 위→아래 순서로 한 카드 안에:
 *  1) 동의서 일괄 V체크 토글 (기본 ON)
 *  2) 서명 패드 (SignaturePad) — 공용 메모리 저장소와 연결, 한 번 쓰면 모든 서명란에 자동 반영
 *  3) 보험사별 원클릭 액션 리스트 — [로고] 보험사 · 공식 양식 · FAX 번호 [번호 복사]
 *     첨부 서류 N개 + 자동 채움 청구서 1장 → [모바일팩스용 PDF 저장] + [양식 위치 직접 보기/편집]
 *  4) 관리자: 공식 양식 PDF 등록 <details> (부모가 adminSection 으로 넘김)
 *
 * PDF는 전부 이 기기에서 만들고 서버로 보내지 않는다(무료). 주민번호 뒷자리·서명 이미지는
 * 공용 저장소(메모리 전용)에서만 읽는다 — localStorage·DB에 저장하지 않는다.
 */
export interface ClaimExportCardProps {
  forms: InsurerClaimForm[]
  faxList: InsurerFax[]
  canManageForms: boolean
  formBusy: boolean
  formNote?: string
  /** [양식 위치 직접 보기/편집] — 부모가 PdfFillEditor 로 연다 */
  onOpenForm: (form: InsurerClaimForm) => void
  onPrev?: () => void
  onGoToStep1?: () => void
  /** 하단에 붙일 관리자 양식 등록 <details> 등 */
  adminSection?: ReactNode
}

function monogram(name: string): string {
  const s = name.replace(/[^가-힣A-Za-z0-9]/g, '')
  return (s.slice(0, 2) || '?').toUpperCase()
}

export default function ClaimExportCard({
  forms,
  faxList,
  canManageForms,
  formBusy,
  formNote,
  onOpenForm,
  onPrev,
  onGoToStep1,
  adminSection
}: ClaimExportCardProps): JSX.Element {
  const ws = useClaimWorkspace()
  const b = ws.basicInfo
  const insuredName = b.insuredName.trim()

  const [exporting, setExporting] = useState<string | null>(null)
  const [exportStates, setExportStates] = useState<Record<string, { ok: boolean; text: string }>>({})
  const [copyStates, setCopyStates] = useState<Record<string, 'ok' | 'fail'>>({})
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchNote, setBatchNote] = useState<string | undefined>()

  // 이번에 뽑을 보험사: 여러 개 체크했으면 그 목록, 아니면 입력한 한 곳 (중복 제거)
  const targets = useMemo(() => {
    const list = ws.selectedInsurers.length > 0 ? ws.selectedInsurers : ws.insurer.trim() ? [ws.insurer.trim()] : []
    const seen = new Set<string>()
    return list.filter((n) => {
      const key = normalizeInsurerName(n) || n.trim()
      if (!key || seen.has(key)) return false
      seen.add(key)
      return true
    })
  }, [ws.selectedInsurers, ws.insurer])

  const faxMap = useMemo(() => buildInsurerFaxMap(faxList), [faxList])
  const findFax = (name: string): InsurerFax | undefined => {
    const exact = findInsurerFax(faxMap, name)
    if (exact) return exact
    const key = normalizeInsurerName(name) || name.replace(/\s/g, '')
    if (!key) return undefined
    return faxList.find((f) => {
      const fk = normalizeInsurerName(f.insurer) || f.insurer.replace(/\s/g, '')
      return fk.length > 0 && (fk.includes(key) || key.includes(fk))
    })
  }

  // 보험사 로고 — 번들 로고 우선, 없으면 브랜드색 모노그램
  const markByKey = useMemo(() => {
    const map = new Map<string, InsurerPickerItem>()
    for (const g of buildInsurerPickerGroups({ forms: forms.map((f) => f.insurer), faxes: faxList.map((f) => f.insurer) })) {
      for (const it of g.items) {
        const k = normalizeInsurerName(it.name)
        if (k && !map.has(k)) map.set(k, it)
      }
    }
    return map
  }, [forms, faxList])
  const [failedLogos, setFailedLogos] = useState<Record<string, boolean>>({})

  const faxableFiles = useMemo(() => selectFaxableClaimFiles(ws.attachedFiles, ws.analysisDocs), [ws.attachedFiles, ws.analysisDocs])
  const hasFiles = faxableFiles.length > 0
  const excludedCount = ws.attachedFiles.length - faxableFiles.length

  const findForm = (name: string): InsurerClaimForm | undefined => findClaimForm(forms, name)
  const officialTargets = useMemo(() => targets.filter((n) => findForm(n)), [targets, forms])

  const buildValues = (insurer: string): Record<string, string> =>
    buildClaimFormValues({
      customer: { name: b.insuredName, phone: b.insuredPhone, birthDate: b.insuredBirth },
      draft: claimDraftFromWorkspace(ws),
      insurer,
      docs: ws.analysisDocs,
      rrnBack: ws.rrnBack,
      claimDate: b.claimDate
    })

  const fillOpts = { consentChecks: ws.consentChecked, signatureDataUrl: ws.signatureDataUrl }

  const onCopyFax = (insurer: string, fax: string): void => {
    void copyText(fax).then((ok) => {
      setCopyStates((prev) => ({ ...prev, [insurer]: ok ? 'ok' : 'fail' }))
      if (!ok) return
      window.setTimeout(() => {
        setCopyStates((prev) => {
          if (prev[insurer] !== 'ok') return prev
          const next = { ...prev }
          delete next[insurer]
          return next
        })
      }, 2000)
    })
  }

  /** 보험사 1곳 — 자동 채움 청구서(맨 앞장) + 첨부 서류를 1개의 PDF로 병합해 저장(PC)·공유(모바일). */
  const onExportPdf = async (insurer: string, form: InsurerClaimForm | undefined): Promise<void> => {
    if (exporting) return
    const wantForm = Boolean(form) && Boolean(insuredName)
    if (faxableFiles.length === 0 && !wantForm) return
    setExporting(insurer)
    setExportStates((prev) => {
      if (!(insurer in prev)) return prev
      const next = { ...prev }
      delete next[insurer]
      return next
    })
    try {
      const docs: ClaimPdfInput[] = []
      let formIncluded = false
      let notice = ''
      if (form && insuredName) {
        const values = buildValues(insurer)
        try {
          const { fillPdf } = await import('@renderer/services/files/pdfFill')
          const built = await buildFilledClaimFormPdf(form, values, { download: downloadClaimForm, fill: fillPdf }, fillOpts)
          if (built.ok && built.bytes) {
            docs.push({ name: `${form.insurer}_청구서_자동채움.pdf`, type: 'application/pdf', bytes: built.bytes })
            formIncluded = true
          } else {
            notice = `${built.error ?? '자동 채움 청구서를 만들지 못했습니다.'} 첨부 서류만 저장했습니다.`
          }
        } catch {
          notice = '자동 채움 청구서를 만들지 못해 첨부 서류만 저장했습니다.'
        }
      } else if (form && !insuredName) {
        notice = '성명이 비어 있어 자동 채움 청구서는 넣지 않았습니다.'
      }
      const pickedDocs = await Promise.all(
        faxableFiles.map(async (f) => ({
          name: f.name,
          type: f.type,
          bytes: new Uint8Array(await f.arrayBuffer())
        }))
      )
      docs.push(...pickedDocs)
      if (docs.length === 0) throw new Error(notice || 'PDF로 저장할 서류가 없습니다.')
      const bytes = await mergeClaimDocuments(docs)
      const filename = buildClaimPdfFilename({ customerName: insuredName || null, insurer, date: new Date() })
      const res = await saveClaimPdf(bytes, filename)
      if (res.mode === 'cancelled') return // 공유 취소는 조용히 무시
      const sizeMb = (bytes.byteLength / 1024 / 1024).toFixed(1)
      const text =
        (res.mode === 'share'
          ? `공유 창으로 넘겼습니다 · ${filename} (${sizeMb}MB)`
          : `PDF로 저장했습니다 · ${filename} (${sizeMb}MB)`) +
        (formIncluded ? ' · 자동 채움 청구서 포함' : '') +
        (notice ? ` · ${notice}` : '')
      setExportStates((prev) => ({ ...prev, [insurer]: { ok: true, text } }))
    } catch (e) {
      setExportStates((prev) => ({
        ...prev,
        [insurer]: { ok: false, text: e instanceof Error ? e.message : 'PDF를 만들지 못했습니다.' }
      }))
    } finally {
      setExporting(null)
    }
  }

  /** 공식 양식이 2곳 이상이면 자동 채움 청구서를 한 PDF로 묶어 내려받는다(기존 기능 유지). */
  const downloadOfficialBatch = async (): Promise<void> => {
    if (officialTargets.length === 0 || batchBusy || formBusy) return
    setBatchBusy(true)
    setBatchNote(undefined)
    try {
      const { fillPdf, mergePdfs } = await import('@renderer/services/files/pdfFill')
      const parts: Uint8Array[] = []
      const failed: string[] = []
      for (const name of officialTargets) {
        const form = findForm(name)
        if (!form) continue
        const res = await buildFilledClaimFormPdf(form, buildValues(name), { download: downloadClaimForm, fill: fillPdf }, fillOpts)
        if (!res.ok || !res.bytes) {
          failed.push(res.error ? `${name} — ${res.error}` : name)
          continue
        }
        parts.push(res.bytes)
      }
      if (parts.length > 0) {
        const merged = await mergePdfs(parts)
        downloadClaimPdf(merged, `청구서_${insuredName || '고객'}_${parts.length}개사.pdf`)
      }
      setBatchNote(
        [parts.length ? `공식 양식 ${parts.length}곳을 한 PDF로 내려받았습니다.` : '', failed.length ? `만들지 못함: ${failed.join(' / ')}` : '']
          .filter(Boolean)
          .join(' · ')
      )
    } catch {
      setBatchNote('한꺼번에 뽑는 중 오류가 발생했습니다. 보험사별 [모바일팩스용 PDF 저장]을 이용해주세요.')
    }
    setBatchBusy(false)
  }

  const prevBtnCls =
    'inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-[#cbd5e1] bg-white px-4 py-2.5 text-[14.5px] font-bold text-[#334155] hover:bg-[#f1f5f9] sm:w-auto'

  return (
    <section className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-5" aria-label="동의 · 서명 · 최종 PDF">
      <ClaimStepHeading
        step={4}
        title="동의 · 서명 · 최종 PDF"
        desc="동의서 일괄 체크와 서명을 한 번만 넣고, 보험사별 모바일팩스용 PDF를 저장하세요 — 전부 이 기기에서 무료로 만듭니다."
      />

      {/* 1) 동의서 일괄 V체크 */}
      <div className="mt-4">
        <label className="flex min-h-[44px] cursor-pointer items-start gap-2.5 rounded-xl border border-[#cfe3ff] bg-[#f5f9ff] px-3 py-3">
          <input
            type="checkbox"
            checked={ws.consentChecked}
            onChange={(e) => setClaimConsentChecked(e.target.checked)}
            className="mt-0.5 h-5 w-5 shrink-0 accent-[#2272eb]"
          />
          <span className="text-[14px] leading-5 text-[#334155]">
            <b className="text-[#0e1e3a]">동의서 일괄 V체크</b>
            <span className="ml-1 rounded-md bg-[#e8f3ff] px-1.5 py-0.5 text-[11.5px] font-bold text-[#1b64da]">기본 켜짐</span>
            <span className="mt-0.5 block text-[12.5px] leading-5 text-[#64748b]">
              하단 동의서의 ‘동의함 □’ 칸을 한 번에 체크합니다. 끄면 동의 칸을 비워 둡니다.
            </span>
          </span>
        </label>
      </div>

      {/* 2) 서명 패드 */}
      <div className="mt-4">
        <h3 className="text-[13.5px] font-extrabold text-[#1b64da]">
          서명 패드 <span className="font-semibold text-[#64748b]">— 한 번 쓰면 모든 보험사 서명란에 자동 반영</span>
        </h3>
        <div className="mt-1.5 max-w-md">
          <SignaturePad
            value={ws.signatureDataUrl}
            onChange={setClaimSignatureDataUrl}
            hint="본인(서명권자)이 직접 서명한 이미지가 모든 청구서 서명란에 들어갑니다 · 서명·주민번호 뒷자리는 기기에 저장하지 않습니다(새로고침 시 초기화)"
          />
        </div>
      </div>

      <hr className="my-4 border-[#e2e8f0]" />

      {/* 3) 보험사별 원클릭 액션 리스트 */}
      <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-1">
        <h3 className="text-[13.5px] font-extrabold text-[#1b64da]">보험사별 원클릭 — 번호 복사 · 모바일팩스용 PDF 저장</h3>
        <span className="text-[12px] font-semibold text-[#64748b]">
          첨부 서류 {faxableFiles.length}개{excludedCount > 0 ? ` (증권·약관 ${excludedCount}개 제외)` : ''} · PDF는 이 기기에서 무료로 만듭니다
        </span>
      </div>

      {targets.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#cbd5e1] bg-[#f8fafc] px-3 py-8 text-center">
          <p className="text-[14.5px] font-bold text-[#0e1e3a]">아직 고른 보험사가 없습니다.</p>
          <p className="mt-1 text-[13px] text-[#64748b]">보험사를 고르면 여기에 보험사별 양식·팩스번호·PDF 저장 버튼이 나옵니다.</p>
          {onPrev ? (
            <button type="button" onClick={onPrev} className={`${prevBtnCls} mt-3`}>
              <ArrowLeft className="h-4 w-4" /> 보험사 선택으로
            </button>
          ) : null}
        </div>
      ) : (
        <ul className="space-y-2.5">
          {targets.map((name) => {
            const form = findForm(name)
            const fx = findFax(name)
            const fxNote = fx ? undefined : noFixedFaxNote(name)
            const pickerItem = markByKey.get(normalizeInsurerName(name))
            const logoFailed = failedLogos[name]
            const bits: string[] = []
            if (hasFiles) bits.push(`첨부 서류 ${faxableFiles.length}개`)
            if (form) bits.push(insuredName ? '자동 채움 청구서 1장' : '자동 채움 청구서 (성명 입력 필요)')
            const summary = bits.length > 0 ? bits.join(' + ') : '저장할 서류 없음'
            const canExport = exporting === null && (hasFiles || (Boolean(form) && Boolean(insuredName)))
            const expState = exportStates[name]
            return (
              <li key={name} className="rounded-2xl border border-[#e2e8f0] bg-[#f8fafc] p-3 sm:p-3.5">
                {/* 헤더 — [로고] 보험사 · 공식 양식 · FAX [번호 복사] */}
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    {pickerItem?.logo && !logoFailed ? (
                      <>
                        <img
                          src={`/insurer-logos/${pickerItem.logo}`}
                          alt=""
                          loading="lazy"
                          draggable={false}
                          onError={() => setFailedLogos((prev) => ({ ...prev, [name]: true }))}
                          className="h-6 max-w-[84px] shrink-0 object-contain object-left"
                        />
                        {/* 로고(워드마크)가 회사명을 담고 있어 화면에는 한 번만 보이게 하고 이름은 접근성용으로만 둔다 */}
                        <span className="sr-only">{name}</span>
                      </>
                    ) : (
                      <>
                        <span
                          aria-hidden="true"
                          className="flex h-6 shrink-0 items-center justify-center rounded-lg px-1.5 text-[12px] font-extrabold leading-none"
                          style={{
                            minWidth: 24,
                            background: `${pickerItem?.color ?? '#2272eb'}16`,
                            color: pickerItem?.color ?? '#2272eb'
                          }}
                        >
                          {pickerItem?.mark ?? monogram(name)}
                        </span>
                        <span className="text-[15px] font-extrabold text-[#0e1e3a]">{name || '보험사 미상'}</span>
                      </>
                    )}
                    {form ? (
                      <span className="rounded-md border border-[#b3d4ff] bg-[#e8f3ff] px-1.5 py-0.5 text-[11.5px] font-bold leading-none text-[#1b64da]">
                        공식 양식
                      </span>
                    ) : (
                      <span className="rounded-md border border-[#fcd34d] bg-[#fef3c7] px-1.5 py-0.5 text-[11.5px] font-bold leading-none text-[#92400e]">
                        공식 양식 미등록
                      </span>
                    )}
                    {fx ? (
                      <span className="text-[13px] font-bold tabular-nums text-[#334155]" title={fx.memo || fx.label || undefined}>
                        FAX {fx.fax}
                      </span>
                    ) : fxNote ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11.5px] font-bold text-amber-800" title={fxNote}>
                        {fxNote}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11.5px] font-bold text-rose-600">
                        <AlertTriangle className="h-3 w-3" /> 팩스번호 미등록
                      </span>
                    )}
                    {fx ? (
                      <button
                        type="button"
                        onClick={() => onCopyFax(name, fx.fax)}
                        className={[
                          'inline-flex min-h-[44px] items-center gap-1 rounded-lg border px-2.5 text-[12px] font-bold transition sm:min-h-[36px]',
                          copyStates[name] === 'ok'
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                            : 'border-[#cbd5e1] bg-white text-[#334155] hover:border-[#2272eb]'
                        ].join(' ')}
                      >
                        {copyStates[name] === 'ok' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        {copyStates[name] === 'ok' ? '복사됨' : '번호 복사'}
                      </button>
                    ) : null}
                    {copyStates[name] === 'fail' ? <span className="text-[11.5px] font-bold text-rose-600">복사 실패</span> : null}
                  </div>
                </div>

                {/* 본문 — 첨부 서류 N개 + 자동 채움 청구서 1장 → [모바일팩스용 PDF 저장] */}
                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-2">
                  <span className="text-[13px] font-semibold text-[#334155]">{summary}</span>
                  <span aria-hidden="true" className="hidden text-[#94a3b8] sm:inline">
                    →
                  </span>
                  <button
                    type="button"
                    onClick={() => void onExportPdf(name, form)}
                    disabled={!canExport}
                    className={[
                      'inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-[13.5px] font-extrabold transition',
                      canExport ? 'bg-[#2272eb] text-white hover:brightness-110' : 'cursor-not-allowed bg-[#e2e8f0] text-[#64748b]'
                    ].join(' ')}
                  >
                    {exporting === name ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4" />}
                    {exporting === name ? 'PDF 만드는 중…' : '모바일팩스용 PDF 저장'}
                  </button>
                  {form ? (
                    <button
                      type="button"
                      onClick={() => onOpenForm(form)}
                      disabled={formBusy}
                      className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[#cbd5e1] bg-white px-3.5 py-2 text-[13.5px] font-bold text-[#334155] hover:border-[#2272eb] hover:bg-[#f1f5f9] disabled:opacity-50"
                    >
                      {formBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileSignature className="h-3.5 w-3.5" />}
                      양식 위치 직접 보기/편집
                    </button>
                  ) : null}
                </div>

                {form && !insuredName ? (
                  <p className="mt-1.5 text-[12.5px] text-[#64748b]">성명을 입력하면 자동 채움 청구서가 함께 들어갑니다(첨부 서류만 저장할 수 있습니다).</p>
                ) : null}
                {!form ? (
                  <p className="mt-1.5 text-[12.5px] leading-5 text-[#92400e]">
                    공식 양식 미등록 —{' '}
                    {canManageForms
                      ? '아래 ‘관리자: 공식 양식 PDF 등록’에서 이 보험사 청구서 PDF를 등록하세요.'
                      : '총무·대표에게 양식 등록을 요청하세요.'}{' '}
                    {hasFiles ? '지금은 첨부 서류만 PDF로 저장됩니다.' : '첨부 서류를 올리면 서류만이라도 PDF로 저장할 수 있습니다.'}
                  </p>
                ) : null}
                {!hasFiles && form && insuredName ? (
                  <p className="mt-1.5 text-[12.5px] text-[#64748b]">첨부 서류가 없어도 자동 채움 청구서만으로 PDF를 저장할 수 있습니다.</p>
                ) : null}
                {canExport || hasFiles || form ? null : (
                  <p className="mt-1.5 text-[12.5px] font-semibold text-[#92400e]">
                    저장할 첨부 서류가 없고 공식 양식도 등록되지 않았습니다.
                  </p>
                )}
                {expState ? (
                  <p role="status" className={['mt-1.5 text-[12.5px] font-semibold', expState.ok ? 'text-[#065f46]' : 'text-rose-600'].join(' ')}>
                    {expState.ok ? '✓ ' : ''}
                    {expState.text}
                  </p>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}

      {officialTargets.length >= 2 ? (
        <div className="mt-3">
          <button
            type="button"
            onClick={() => void downloadOfficialBatch()}
            disabled={batchBusy || formBusy || !insuredName}
            className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-[#93c5fd] bg-[#e8f3ff] px-4 py-3 text-[14.5px] font-extrabold text-[#1957c2] hover:border-[#2272eb] hover:bg-[#dbeafe] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {batchBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSignature className="h-4 w-4" />}
            공식 양식 {officialTargets.length}곳 한 PDF로 받기
          </button>
          {!insuredName ? <p className="mt-1 text-[12.5px] text-[#64748b]">피보험자 성명을 입력하면 한꺼번에 받기가 켜집니다.</p> : null}
          {batchNote ? (
            <p role="status" className="mt-1.5 rounded-xl border border-[#b3d4ff] bg-[#e8f3ff] px-3 py-2 text-[13px] font-semibold text-[#1957c2]">
              {batchNote}
            </p>
          ) : null}
        </div>
      ) : null}

      {formNote ? (
        <p role="status" className="mt-3 rounded-xl border border-[#b3d4ff] bg-[#e8f3ff] px-3 py-2 text-[13px] font-semibold text-[#1957c2]">
          {formNote}
        </p>
      ) : null}

      <p className="mt-3 text-[12.5px] leading-5 text-[#64748b]">
        하단 동의서의 ‘동의함 □’은 ‘동의서 일괄 V체크’가 켜져 있으면 자동으로 체크됩니다. 서명은 서명 패드에 직접 쓴 이미지가 서명란에
        들어갑니다(서명 이미지·주민번호 뒷자리는 기기에 저장하지 않습니다). PDF는 이 기기에서 바로 만들며 서버로 보내지 않습니다(요금 없음).
      </p>

      {adminSection}

      <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
        {onPrev ? (
          <button type="button" onClick={onPrev} className={prevBtnCls}>
            <ArrowLeft className="h-4 w-4" /> 이전: 보험사 선택
          </button>
        ) : (
          <span />
        )}
        {onGoToStep1 ? (
          <button
            type="button"
            onClick={onGoToStep1}
            className="text-[13px] font-bold text-[#1b64da] underline-offset-4 hover:underline"
          >
            1 정보로 돌아가기
          </button>
        ) : null}
      </div>
    </section>
  )
}
