import DraftNotice from '@renderer/components/system/DraftNotice'
import { useDraft } from '@renderer/services/draft/draftStore'
import { inferInsurerFromFileName, birthToYYMMDD } from '@renderer/services/insurance-claim/claimFormDefaults'
import ClaimInsurerPicker from '@renderer/components/insurance-claim/ClaimInsurerPicker'
import ClaimBasicInfoCard, { type ClaimBasicInfoValues } from '@renderer/components/insurance-claim/ClaimBasicInfoCard'
import ClaimStepBar, { ClaimStepHeading } from '@renderer/components/insurance-claim/ClaimStepBar'
import ClaimSummaryAside from '@renderer/components/insurance-claim/ClaimSummaryAside'
import ClaimDocsStep from '@renderer/components/insurance-claim/ClaimDocsStep'
import ClaimExportCard from '@renderer/components/insurance-claim/ClaimExportCard'
import { Field, NfcInput, claimInputCls } from '@renderer/components/insurance-claim/ClaimTextFields'
import {
  applyClaimWorkspaceDraft,
  claimDraftFromWorkspace,
  claimTypeLabel,
  consumeClaimFormTabRequest,
  effectiveClaimAccount,
  effectivePolicyholderName,
  getClaimWorkspaceState,
  isClaimWorkspaceDraftEmpty,
  patchClaimBasicInfo,
  pickClaimCustomer,
  resetClaimWorkspace,
  setClaimInsurerDirect,
  setClaimRrnBack,
  setClaimWorkspaceStep,
  toggleClaimInsurer,
  useClaimWorkspace,
  type ClaimWorkspaceDraft
} from '@renderer/services/insurance-claim/claimWorkspaceStore'
import { fetchMyStaffPhone } from '@renderer/services/insurance-claim/claimStaffPhone'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ChevronDown, FileSignature, Loader2, Upload } from 'lucide-react'
import type { CustomerRecord } from '@shared/commercial/models'
import { useSession } from '@renderer/navigation/SessionContext'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import { listInsurerFax, type InsurerFax } from '@renderer/services/insurance-claim/claimFaxService'
import { listCustomers } from '@renderer/services/commercial/customerService'
import { isAdminRole, isBackOffice } from '@renderer/navigation/roleAccess'
import {
  listClaimForms,
  uploadClaimForm,
  downloadClaimForm,
  saveClaimFormTemplate,
  type InsurerClaimForm
} from '@renderer/services/insurance-claim/claimFormLibrary'
import { buildClaimFormItemsForForm, findClaimForm } from '@renderer/services/insurance-claim/claimFormFill'

/**
 * ③ 보험금 청구 — 4단계 보험금 청구서 작성 독립 화면 (라우트 `claim-form`, 2026-12-23 PR 3).
 *
 * 1) 정보 → 2) 보험사 → 3) 서류·분석 → 4) 동의·서명·최종 PDF.
 * 원래 설계사 1분 도구(FcQuickToolsPage) 안의 탭이었던 것을 보험금 허브 ③ 으로 독립시켰다.
 * 값은 공용 메모리 저장소(claimWorkspaceStore)로 청구비서·보험금 발굴과 공유하고,
 * 비민감 항목만 기존 localStorage 초안(`fc-tools-claim`)으로 왕복한다.
 */

/** 작성 중인 청구서 임시 저장 내용 — 비민감 항목만(claimWorkspaceStore.ClaimWorkspaceDraft). */
type ClaimDraft = ClaimWorkspaceDraft

const PdfFillEditor = lazy(() => import('@renderer/components/files/PdfFillEditor'))

export default function ClaimFormPage(): JSX.Element {
  const { session } = useSession()
  const { navigate } = useNavigation()
  const ws = useClaimWorkspace()
  const basic = ws.basicInfo
  const picked = ws.selectedInsurers
  const insurer = ws.insurer
  const step = ws.step
  const [faxList, setFaxList] = useState<InsurerFax[]>([])
  const [customers, setCustomers] = useState<CustomerRecord[]>([])

  // 보험사별 공식 양식(등록된 PDF)
  const canManageForms = isAdminRole(session.role) || isBackOffice(session.role)
  const [forms, setForms] = useState<InsurerClaimForm[]>([])
  const [formBusy, setFormBusy] = useState(false)
  const [formNote, setFormNote] = useState<string | undefined>()
  const [editing, setEditing] = useState<{ form: InsurerClaimForm; data: ArrayBuffer } | null>(null)
  const uploadRef = useRef<HTMLInputElement>(null)
  const [dragOver, setDragOver] = useState(false)
  const [fromDraft, setFromDraft] = useState(false)
  const loadForms = (): void => void listClaimForms().then(setForms)

  useEffect(() => {
    void listInsurerFax().then((r) => setFaxList(r.items))
    void listCustomers({ mineOnly: true }).then((r) => setCustomers(r.customers))
    loadForms()
  }, [])

  // 담당자(FC) 연락처 — 로그인한 직원 프로필(profiles.phone)로 자동 채움. 이미 적어 둔 값은 덮지 않고,
  // 데모·오프라인·번호 미등록이면 빈 값으로 두어 직접 입력할 수 있게 한다(안전 폴백).
  const fillFcPhone = (): void => {
    void fetchMyStaffPhone(session.id).then((phone) => {
      if (!phone) return
      if (!getClaimWorkspaceState().basicInfo.fcPhone.trim()) patchClaimBasicInfo({ fcPhone: phone })
    })
  }
  useEffect(() => {
    let alive = true
    void fetchMyStaffPhone(session.id).then((phone) => {
      if (!alive || !phone) return
      if (!getClaimWorkspaceState().basicInfo.fcPhone.trim()) patchClaimBasicInfo({ fcPhone: phone })
    })
    return () => {
      alive = false
    }
  }, [session.id])

  // 비민감 항목만 기존 localStorage 초안(fc-tools-claim)으로 왕복한다.
  // 주민 뒷자리(rrnBack)·서명(signatureDataUrl)·첨부 서류(attachedFiles)는 메모리 전용이라 초안에 넣지 않는다.
  // 청구비서의 [이 결과로 청구서 만들기 →]·보험금 발굴의 [보험금 청구 →] 로 막 들어온 경우에는
  // 방금 넣은 값을 옛 초안으로 덮지 않게 복원을 한 번 건넌다.
  const skipDraftRestoreOnce = useRef(getClaimWorkspaceState().formTabRequested > 0)
  const claimDraft = claimDraftFromWorkspace(ws)
  const claimDraftEmpty = isClaimWorkspaceDraftEmpty(claimDraft)
  useDraft<ClaimDraft>('fc-tools-claim', session.id, claimDraftEmpty ? null : claimDraft, (d) => {
    if (skipDraftRestoreOnce.current) {
      skipDraftRestoreOnce.current = false
      return
    }
    applyClaimWorkspaceDraft(d)
    setFromDraft(true)
  })
  // 다른 화면(청구비서 등)의 이동 요청은 이 화면이 열린 것으로 처리한다 — 다음 방문 때 옛 초안 복원이 막히지 않게.
  useEffect(() => {
    if (getClaimWorkspaceState().formTabRequested > 0) consumeClaimFormTabRequest()
  }, [ws.formTabRequested])

  const resetClaim = (): void => {
    resetClaimWorkspace()
    setFromDraft(false)
    // 초기화해도 담당자(FC) 연락처는 다시 채워 둔다.
    fillFcPhone()
  }

  const norm = (n: string): string => n.replace(/\s/g, '')
  const findFax = (name: string): InsurerFax | undefined => {
    const key = norm(name)
    if (!key) return undefined
    return faxList.find((f) => norm(f.insurer) === key) ?? faxList.find((f) => norm(f.insurer).includes(key) || key.includes(norm(f.insurer)))
  }
  const findForm = (name: string): InsurerClaimForm | undefined => findClaimForm(forms, name)

  // 이번에 뽑을 보험사: 여러 개 체크했으면 그 목록, 아니면 입력한 한 곳
  const targets = useMemo(() => (picked.length > 0 ? picked : insurer.trim() ? [insurer.trim()] : []), [picked, insurer])

  // 생년월일에서 주민번호 앞 6자리(YYMMDD)를 만든다. 뒷자리 7자리가 있으면 14자 전체를 채운다.
  const birth6 = useMemo(() => birthToYYMMDD(basic.insuredBirth) ?? '', [basic.insuredBirth])
  const rrnFull = birth6 && ws.rrnBack.length === 7 ? `${birth6}-${ws.rrnBack}` : birth6

  // 공식 양식에 눌러서 넣을 값 (키는 양식 자동 배치 템플릿과 공유)
  const presets = useMemo(() => {
    const acc = effectiveClaimAccount(basic)
    const manualAccount = basic.accountMode === 'manual'
    return [
      { key: 'insuredName', label: '성명', value: basic.insuredName },
      { key: 'claimType', label: '상해/질병', value: claimTypeLabel(basic.claimType) },
      { key: 'policyholderName', label: '계약자', value: effectivePolicyholderName(basic) },
      { key: 'insuredBirth', label: '생년월일', value: basic.insuredBirth.replace(/-/g, '.') },
      { key: 'insuredRrn', label: '주민번호', value: rrnFull },
      { key: 'insuredPhone', label: '연락처', value: basic.insuredPhone },
      { key: 'fcPhone', label: '담당자 연락처', value: basic.fcPhone },
      { key: 'policyNo', label: '증권번호', value: basic.policyNo },
      { key: 'accidentDate', label: '사고일', value: basic.accidentDate.replace(/-/g, '.') },
      { key: 'hospital', label: '병원명', value: basic.hospital },
      { key: 'diagnosis', label: '진단명', value: basic.diagnosis },
      { key: 'detail', label: '사고경위', value: basic.detail },
      // 당사 자동이체계좌면 계좌 3칸은 비운다(직접 입력이면 기존 그대로).
      { key: 'bank', label: '은행', value: acc.bank },
      { key: 'account', label: '계좌번호', value: acc.account },
      { key: 'accountHolder', label: '예금주', value: manualAccount ? acc.accountHolder || basic.insuredName : '' },
      { key: 'claimDate', label: '청구일', value: basic.claimDate.replace(/-/g, '.') }
    ]
  }, [basic, rrnFull])
  // 공식 양식 자동 채움 공통 옵션 — 동의 V체크·서명(메모리 전용, 공용 저장소에서 읽음)
  const claimFillOpts = { consentChecks: ws.consentChecked, signatureDataUrl: ws.signatureDataUrl }

  const openOfficial = async (form: InsurerClaimForm | undefined): Promise<void> => {
    if (!form || formBusy) return
    setFormBusy(true)
    setFormNote(undefined)
    const res = await downloadClaimForm(form)
    setFormBusy(false)
    if (!res.ok || !res.data) {
      setFormNote(res.error ?? '양식 파일을 불러오지 못했습니다.')
      return
    }
    setEditing({ form, data: res.data })
  }

  // 공식 양식 PDF 등록 — 여러 개를 한 번에(드래그 포함). 파일 이름에서 보험사를 찾고,
  // 못 찾으면 한 개일 때만 입력한 보험사로 등록한다.
  const onUploadForms = async (list: FileList | File[] | null | undefined): Promise<void> => {
    const files = Array.from(list ?? [])
    if (files.length === 0 || formBusy) return
    setFormBusy(true)
    const known = faxList.map((f) => f.insurer)
    const done: string[] = []
    const failed: string[] = []
    for (const file of files) {
      const target = inferInsurerFromFileName(file.name, known) ?? (files.length === 1 ? insurer.trim() : '')
      if (!target) {
        failed.push(`${file.name} (파일 이름에 보험사 이름이 없습니다)`)
        continue
      }
      const res = await uploadClaimForm(target, file)
      if (res.ok) done.push(target)
      else failed.push(`${file.name} (${res.error ?? '등록 실패'})`)
    }
    setFormBusy(false)
    if (uploadRef.current) uploadRef.current.value = ''
    setFormNote([done.length ? `등록 완료: ${done.join(', ')}` : '', failed.length ? `등록 안 됨: ${failed.join(' / ')}` : ''].filter(Boolean).join(' · '))
    if (done.length) {
      loadForms()
      if (!insurer.trim()) setClaimInsurerDirect(done[0])
    }
  }

  const pickCustomer = (id: string): void => {
    const c = customers.find((x) => x.id === id)
    if (c) pickClaimCustomer(c)
  }

  const basicValues: ClaimBasicInfoValues = {
    custQuery: basic.custQuery,
    claimType: basic.claimType,
    policyholderName: basic.policyholderName,
    policyholderSameAsInsured: basic.policyholderSameAsInsured,
    insuredName: basic.insuredName,
    insuredBirth: basic.insuredBirth,
    rrnBack: ws.rrnBack,
    insuredPhone: basic.insuredPhone,
    fcPhone: basic.fcPhone,
    accidentDate: basic.accidentDate,
    hospital: basic.hospital,
    diagnosis: basic.diagnosis,
    detail: basic.detail,
    accountMode: basic.accountMode,
    bank: basic.bank,
    account: basic.account,
    accountHolder: basic.accountHolder,
    policyNo: basic.policyNo,
    claimDate: basic.claimDate
  }
  const handleBasicChange = (patch: Partial<ClaimBasicInfoValues>): void => {
    const { rrnBack, ...rest } = patch
    if (rrnBack !== undefined) setClaimRrnBack(rrnBack)
    if (Object.keys(rest).length > 0) patchClaimBasicInfo(rest)
  }

  const prevBtnCls =
    'inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-[#cbd5e1] bg-white px-4 py-2.5 text-[14.5px] font-bold text-[#334155] hover:bg-[#f1f5f9] sm:w-auto'
  const nextBtnCls =
    'inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#2272eb] px-5 py-3 text-[15px] font-extrabold text-white hover:brightness-110 sm:w-auto'

  // 관리자 전용 — 공식 양식 PDF 등록(Step 4 카드 하단 접힘 안에 들어간다)
  const adminSection = canManageForms ? (
    <details className="group mt-3 rounded-xl border border-[#e2e8f0] bg-[#f8fafc]">
      <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-[13.5px] font-bold text-[#334155] [&::-webkit-details-marker]:hidden">
        <span>
          관리자: 공식 양식 PDF 등록 <span className="font-semibold text-[#64748b]">— 청구서 PDF를 끌어다 놓거나 파일 선택 (여러 개 가능)</span>
        </span>
        <ChevronDown className="h-4 w-4 shrink-0 text-[#64748b] transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div className="border-t border-[#e2e8f0] px-3 py-3">
        <div
          onDragOver={(e) => {
            e.preventDefault()
            setDragOver(true)
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragOver(false)
            void onUploadForms(e.dataTransfer.files)
          }}
          className={['rounded-xl border-2 border-dashed px-3 py-3 text-center', dragOver ? 'border-[#2272eb] bg-[#dbeafe]' : 'border-[#cbd5e1] bg-white'].join(' ')}
        >
          <input ref={uploadRef} type="file" accept="application/pdf" multiple className="hidden" onChange={(e) => void onUploadForms(e.target.files)} />
          <p className="text-[13.5px] font-semibold text-[#334155]">공식 양식 PDF를 여기로 끌어다 놓으세요 (여러 개 가능)</p>
          <p className="mt-0.5 text-[12.5px] text-[#64748b]">
            파일 이름에 보험사 이름이 있으면 자동으로 그 보험사 양식으로 등록됩니다. 예) 삼성화재_청구서.pdf
          </p>
          <button
            type="button"
            onClick={() => uploadRef.current?.click()}
            disabled={formBusy}
            className="mt-2 inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white px-3 py-1.5 text-[13.5px] font-bold text-[#334155] hover:bg-[#f1f5f9] disabled:opacity-50"
          >
            {formBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />} {formBusy ? '등록 중…' : '파일 선택'}
          </button>
        </div>
      </div>
    </details>
  ) : null

  return (
    <div className="space-y-4 text-[#0e1e3a]">
      {/* 제목 + 단계 칩 한 줄 (2027-01 새 디자인 — 예전 '고객 요약' 줄·큰 단계 버튼 카드를 합쳤다) */}
      <div className="flex flex-wrap items-center gap-3 rounded-[22px] border border-[#e2e8f0] bg-white px-4 py-3.5 text-[#0e1e3a] sm:px-5">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#e8f3ff]">
          <FileSignature className="h-5 w-5 text-[#2272eb]" />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-[19px] font-extrabold leading-tight text-[#0e1e3a]">③ 보험금 청구</h1>
          <p className="mt-0.5 text-[12.5px] text-[#64748b]">정보만 넣으면 청구서·동의서 PDF까지 한 번에</p>
        </div>
        <ClaimStepBar step={step} onStepChange={setClaimWorkspaceStep} className="w-full lg:w-auto" />
      </div>

      {fromDraft ? <DraftNotice onReset={resetClaim} onClose={() => setFromDraft(false)} /> : null}

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="min-w-0 space-y-4">
      {step === 1 ? (
        <ClaimBasicInfoCard
          values={basicValues}
          onChange={handleBasicChange}
          customers={customers}
          onPickCustomer={pickCustomer}
          onNext={() => setClaimWorkspaceStep(2)}
        />
      ) : null}

      {step === 2 ? (
        <section className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-5" aria-label="보험사 선택">
          <ClaimStepHeading
            step={2}
            title="보험사 선택"
            desc="여러 곳 선택할 수 있습니다. 고른 보험사는 오른쪽 ‘청구 요약’에 바로 보입니다. 다시 누르면 해제됩니다."
          />
          <ClaimInsurerPicker
            className="mt-3"
            forms={forms.map((f) => f.insurer)}
            faxes={faxList.map((f) => f.insurer)}
            faxDirectory={faxList.map((f) => ({ insurer: f.insurer, fax: f.fax, label: f.label }))}
            picked={picked}
            current={insurer}
            onToggle={toggleClaimInsurer}
            directInput={
              <Field
                label="보험사 * (목록에 없으면 직접 입력)"
                hint="목록에 없는 보험사명을 직접 적으면 그 이름이 현재 보험사가 됩니다. 두 곳 이상 체크한 상태에서는 체크가 유지됩니다."
              >
                <NfcInput
                  list="claim-form-insurers"
                  value={insurer}
                  onValue={setClaimInsurerDirect}
                  placeholder="예) 삼성화재"
                  className={claimInputCls}
                />
                <datalist id="claim-form-insurers">
                  {faxList.map((f) => (
                    <option key={f.id} value={f.insurer} />
                  ))}
                </datalist>
              </Field>
            }
          />
          {/* 고른 보험사별 접수 팩스번호 — 고른 곳 모두 한눈에 */}
          <div className="mt-4 rounded-2xl border border-[#e2e8f0] bg-[#f8fafc] p-3" data-testid="claim-step2-fax-list">
            <div className="text-[13px] font-extrabold text-[#334155]">
              고른 보험사 <span className="text-[#2272eb]">{targets.length}곳</span> · 접수 팩스
            </div>
            {targets.length === 0 ? (
              <p className="mt-1 text-[13px] text-[#64748b]">보험사를 고르면 등록된 접수 팩스번호가 여기 뜹니다.</p>
            ) : (
              <ul className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {targets.map((name) => {
                  const fx = findFax(name)
                  return (
                    <li key={name} className="flex min-h-[40px] items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 text-[13.5px]">
                      <span className="min-w-0 truncate font-extrabold text-[#0e1e3a]">{name || '보험사 미상'}</span>
                      {fx ? (
                        <span className="shrink-0 font-bold tabular-nums text-[#065f46]">FAX {fx.fax}</span>
                      ) : (
                        <span className="shrink-0 rounded-full bg-[#fef3c7] px-2 py-0.5 text-[12px] font-bold text-[#92400e]">팩스 미등록</span>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
          <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
            <button type="button" onClick={() => setClaimWorkspaceStep(1)} className={prevBtnCls}>
              <ArrowLeft className="h-4 w-4" /> 이전
            </button>
            <button type="button" onClick={() => setClaimWorkspaceStep(3)} className={nextBtnCls}>
              다음: 서류 올리기 →
            </button>
          </div>
        </section>
      ) : null}

      {step === 3 ? (
        <ClaimDocsStep
          onAnalyze={() => navigate({ name: 'claim-assistant' })}
          onSkip={() => setClaimWorkspaceStep(4)}
          onPrev={() => setClaimWorkspaceStep(2)}
        />
      ) : null}

      {step === 4 ? (
        <ClaimExportCard
          forms={forms}
          faxList={faxList}
          canManageForms={canManageForms}
          formBusy={formBusy}
          formNote={formNote}
          onOpenForm={(form) => void openOfficial(form)}
          /* Step 4 [이전] 은 Step 3(서류·AI 분석)으로 돌아간다 — 예전에는 Step 2 로 건너뛰던 버그가 있었다. */
          onPrev={() => setClaimWorkspaceStep(3)}
          onGoToStep1={() => setClaimWorkspaceStep(1)}
          adminSection={adminSection}
        />
      ) : null}
      </div>

      <ClaimSummaryAside
        className="lg:sticky lg:top-4"
        step={step}
        insuredName={basic.insuredName}
        claimTypeLabel={claimTypeLabel(basic.claimType)}
        diagnosis={basic.diagnosis}
        insurers={targets}
        docCount={ws.attachedFiles.length}
      />
      </div>

      {editing ? (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 text-[15px] text-white">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 양식을 여는 중…
            </div>
          }
        >
          <PdfFillEditor
            fileName={`${editing.form.insurer}_청구서_${basic.insuredName.trim() || '고객'}.pdf`}
            data={editing.data}
            presets={presets}
            initialItems={buildClaimFormItemsForForm(
              editing.form,
              // 저장된 위치 우선, 없는 항목은 보험사 기본 위치(예: 삼성화재)로 채운다.
              Object.fromEntries(presets.map((p) => [p.key, p.value])),
              claimFillOpts
            )}
            onItemsSaved={(items) => {
              // 템플릿에는 글자 칸 위치만 저장한다 — 서명 이미지(dataUrl)·체크 항목은 절대 저장하지 않는다.
              void saveClaimFormTemplate(
                editing.form.id,
                items.filter((i) => i.kind === 'text' && !i.signatureDataUrl)
              ).then(loadForms)
            }}
            onClose={() => setEditing(null)}
          />
        </Suspense>
      ) : null}
    </div>
  )
}
