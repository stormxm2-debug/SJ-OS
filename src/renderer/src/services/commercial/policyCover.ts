/**
 * 증권 표지(보장 안내서) — 증권 전달 때 고객에게 함께 드리는 A4 한 장.
 *
 * 목적(대표 지시): 고객이 읽고 나서 ① 보험의 필요성·경각심을 느끼고 ② 담당 설계사를
 * 믿고 ③ 주변에 소개하고 싶어지게. 순수 함수로 HTML 문자열을 만든다 — 화면 미리보기
 * (iframe srcDoc)와 인쇄/PDF 저장이 같은 결과물을 쓰도록.
 *
 * 통계 문구는 출처·기준 연도를 함께 적는다(과장 광고 방지). 사은품·수익 보장 같은
 * 표현은 넣지 않는다.
 */

export interface PolicyCoverInput {
  customerName: string
  insurer?: string
  productName?: string
  contractDate?: string
  monthlyPremium?: string
  /** 주요 보장 — 한 줄에 하나 (예: "암 진단비 5,000만원") */
  coverages?: string
  /** 설계사 인사말 — 비우면 기본 문구 */
  message?: string
  fcName: string
  fcTitle?: string
  fcPhone?: string
  /** 소개 신청 QR (data URL) */
  referralQr?: string
  /** 발행일 (YYYY-MM-DD) */
  issuedOn: string
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)
}

export function defaultCoverMessage(customerName: string): string {
  const who = customerName.trim() || '고객'
  return `${who}님, 오늘의 결정은 '지금'이 아니라 '언젠가의 나와 가족'을 위한 것입니다.\n건강할 때만 준비할 수 있고, 아플 때 가장 큰 힘이 됩니다.\n무슨 일이 생기면 가장 먼저 저를 찾아 주세요. 끝까지 함께하겠습니다.`
}

function fmtDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  return m ? `${m[1]}년 ${Number(m[2])}월 ${Number(m[3])}일` : iso
}

export function buildPolicyCoverHtml(input: PolicyCoverInput): string {
  const who = esc(input.customerName.trim() || '고객')
  const msg = esc((input.message?.trim() || defaultCoverMessage(input.customerName)).trim()).replace(/\n/g, '<br/>')
  const coverageLines = (input.coverages ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const infoRows: [string, string | undefined][] = [
    ['보험사', input.insurer],
    ['상품명', input.productName],
    ['계약일', input.contractDate ? fmtDate(input.contractDate) : undefined],
    ['월 보험료', input.monthlyPremium]
  ]
  const infoHtml = infoRows
    .filter(([, v]) => v && v.trim())
    .map(([k, v]) => `<div class="kv"><span>${k}</span><b>${esc(String(v))}</b></div>`)
    .join('')
  const coverageHtml = coverageLines.length
    ? `<ul class="cov">${coverageLines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`
    : ''
  const fcName = esc(input.fcName || '담당 설계사')
  const fcTitle = esc(input.fcTitle?.trim() || '보험 전문 컨설턴트')
  const fcPhone = input.fcPhone ? esc(input.fcPhone) : ''

  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"/>
<title>${who}님 보장 안내서</title>
<style>
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  html, body { margin: 0; padding: 0; background: #e9edf3; }
  body { font-family: 'Pretendard', 'Apple SD Gothic Neo', 'Malgun Gothic', 'Noto Sans KR', sans-serif; color: #0e1e3a; }
  .page { width: 210mm; height: 297mm; margin: 0 auto; background: #fff; position: relative; overflow: hidden; display: flex; flex-direction: column; }
  .band { background: linear-gradient(120deg, #0e1e3a 0%, #1b3a6b 100%); color: #fff; padding: 9mm 14mm 7mm; position: relative; }
  .band:after { content: ''; position: absolute; left: 14mm; right: 14mm; bottom: 0; height: 1.2mm; background: linear-gradient(90deg, #c6982f, #e6c877, #c6982f); }
  .brand { display: flex; justify-content: space-between; align-items: baseline; font-size: 9pt; letter-spacing: 0.25em; color: #e6c877; font-weight: 700; }
  .brand small { letter-spacing: 0.15em; color: rgba(255,255,255,0.7); font-weight: 500; }
  h1 { margin: 4.5mm 0 2mm; font-size: 21pt; line-height: 1.24; font-weight: 800; letter-spacing: -0.02em; }
  h1 em { font-style: normal; color: #e6c877; }
  .sub { font-size: 10.5pt; color: rgba(255,255,255,0.88); line-height: 1.65; }
  .body { padding: 4.5mm 14mm 0; flex: 1; display: flex; flex-direction: column; gap: 2.6mm; }
  h2 { margin: 0 0 1.4mm; font-size: 11.5pt; font-weight: 800; display: flex; align-items: center; gap: 2mm; }
  h2:before { content: ''; width: 1.4mm; height: 4.2mm; background: #c6982f; border-radius: 1mm; }
  .ages { width: 100%; border-collapse: collapse; }
  .ages th, .ages td { border-bottom: 0.2mm solid #e7ecf3; padding: 1.2mm 2mm; text-align: left; vertical-align: top; font-size: 8.5pt; line-height: 1.35; }
  .ages th { color: #64748b; font-weight: 700; font-size: 7.8pt; background: #f7f9fc; }
  .ages .age { color: #b0821f; font-weight: 800; white-space: nowrap; }
  .ages td.cost { color: #b4231f; font-weight: 700; white-space: nowrap; }
  .foot-note { display: block; margin-top: 1.5mm; font-size: 7pt; color: #94a3b8; line-height: 1.4; }
  .gap { margin: 0; font-size: 8.8pt; line-height: 1.52; color: #334155; }
  .gap b { color: #b4231f; }
  .reframe { background: linear-gradient(120deg, #0e1e3a, #1b3a6b); color: #fff; border-radius: 3mm; padding: 3mm 4mm; display: flex; align-items: center; gap: 4mm; }
  .reframe .big { font-size: 14pt; font-weight: 800; color: #e6c877; line-height: 1.18; white-space: nowrap; text-align: center; }
  .reframe .big small { display: block; font-size: 7.6pt; color: rgba(255,255,255,0.75); font-weight: 600; margin-top: 0.6mm; letter-spacing: 0.02em; }
  .reframe p { margin: 0; font-size: 8.7pt; line-height: 1.5; color: rgba(255,255,255,0.92); }
  .story { margin: 0 0 2.2mm; font-size: 8.9pt; line-height: 1.5; color: #4a3b12; }
  .story b { color: #6b5216; }
  .policy { border: 0.4mm solid #0e1e3a; border-radius: 3mm; padding: 4mm 4.5mm; display: grid; grid-template-columns: 1fr 1fr; gap: 2mm 6mm; }
  .kv { display: flex; gap: 3mm; font-size: 10pt; border-bottom: 0.2mm dashed #dfe5ee; padding-bottom: 1.2mm; }
  .kv span { color: #64748b; width: 18mm; flex-shrink: 0; }
  .cov { grid-column: 1 / -1; margin: 1mm 0 0; padding: 0; list-style: none; display: grid; grid-template-columns: 1fr 1fr; gap: 1.2mm 6mm; }
  .cov li { font-size: 9.8pt; padding-left: 4.5mm; position: relative; }
  .cov li:before { content: '✓'; position: absolute; left: 0; color: #059669; font-weight: 800; }
  .empty { grid-column: 1 / -1; font-size: 9pt; color: #94a3b8; }
  .call { display: grid; grid-template-columns: 1fr 1fr; gap: 1.6mm 6mm; margin: 0; padding: 0; list-style: none; }
  .call li { font-size: 9.6pt; line-height: 1.5; padding-left: 5mm; position: relative; }
  .call li:before { content: '☎'; position: absolute; left: 0; color: #c6982f; }
  .call li b { color: #0e1e3a; }
  .refer { margin-top: auto; background: #fdf7ea; border: 0.4mm solid #e6c877; border-radius: 4mm; padding: 3.8mm 4.2mm; display: flex; gap: 5mm; align-items: stretch; }
  .refer .txt { flex: 1; }
  .refer h3 { margin: 0 0 1.6mm; font-size: 12.5pt; font-weight: 800; color: #6b5216; }
  .refer p { margin: 0 0 2.4mm; font-size: 9.6pt; line-height: 1.6; color: #4a3b12; }
  .lines { display: grid; gap: 2.4mm; }
  .line { display: flex; gap: 3mm; font-size: 8.8pt; color: #8a6a1e; }
  .line span { flex: 1; border-bottom: 0.25mm solid #c6982f; }
  .qr { width: 33mm; text-align: center; display: flex; flex-direction: column; align-items: center; justify-content: center; }
  .qr img { width: 30mm; height: 30mm; border-radius: 2mm; background: #fff; padding: 1mm; border: 0.3mm solid #e6c877; }
  .qr small { margin-top: 1.5mm; font-size: 7.5pt; color: #6b5216; line-height: 1.35; }
  .fc { display: flex; align-items: center; justify-content: space-between; padding: 3.5mm 14mm 8mm; margin-top: 3mm; border-top: 0.3mm solid #dfe5ee; }
  .fc .who b { font-size: 13pt; }
  .fc .who span { font-size: 9pt; color: #64748b; margin-left: 2mm; }
  .fc .who div { font-size: 10.5pt; margin-top: 1mm; font-weight: 700; color: #1b3a6b; }
  .fc .sign { text-align: right; font-size: 9pt; color: #64748b; line-height: 1.6; }
  .fc .sign b { display: block; font-size: 11pt; color: #0e1e3a; }
  @media screen { body { padding: 6mm 0; } .page { box-shadow: 0 2mm 8mm rgba(14,30,58,0.18); } }
  @media print { html, body { background: #fff; } body { padding: 0; } }
</style></head>
<body><div class="page">
  <div class="band">
    <div class="brand">SJ INVEST <small>WEALTH · INSURANCE · FUTURE</small></div>
    <h1><em>${who}</em>님, 오늘부터<br/>든든하게 지켜드리겠습니다.</h1>
    <div class="sub">${msg}</div>
  </div>
  <div class="body">
    <section>
      <h2>요즘, 내 또래에게 실제로 일어나는 일</h2>
      <table class="ages">
        <thead><tr><th>나이대</th><th>자주 생기는 일</th><th>많이 하는 수술·치료</th><th>치료비(예시)</th></tr></thead>
        <tbody>
          <tr><td class="age">30대</td><td>사고·골절, 갑상선, (여성)유방·자궁</td><td>맹장·담낭·갑상선 수술</td><td class="cost">수백만원</td></tr>
          <tr><td class="age">40대</td><td>디스크·관절, 위·대장 용종, 조기암</td><td>내시경 절제·디스크 수술</td><td class="cost">수백~천만원</td></tr>
          <tr><td class="age">50대</td><td>암(위·대장·폐·유방), 심장·뇌혈관</td><td>암 수술·스텐트·백내장</td><td class="cost">수천만원대도</td></tr>
          <tr><td class="age">60대+</td><td>뇌졸중, 무릎·고관절, 암 재발</td><td>인공관절·장기 치료·간병</td><td class="cost">치료+간병 장기</td></tr>
        </tbody>
      </table>
      <span class="foot-note">건강할 때는 멀게 느껴지지만, 누구에게나 순서대로 찾아옵니다. 금액은 상황·본인부담에 따라 다른 예시입니다.</span>
    </section>
    <section>
      <h2>진짜 무서운 건, 치료비 '그 다음'입니다</h2>
      <p class="gap">큰 병은 치료비로 끝나지 않습니다. 일을 쉬는 동안 <b>월급은 멈추고 생활비는 그대로</b> — 통장은 '마이너스'가 됩니다. 모아둔 저축은 치료비로 빠지고 생활비까지 겹치면 가족 전체가 흔들립니다. 보험금은 바로 그 <b>'공백'을 대신 메워</b> 일상을 지킵니다. '어떻게 버틸까'가 아니라 '이미 준비돼 있다'가 되는 것 — 그게 ${who}님이 오늘 하신 준비입니다.</p>
    </section>
    <section class="reframe">
      <div class="big">20년 ≈ 중형차 한 대<small>매일 조금씩이라 작아 보여도</small></div>
      <p>매달 내는 보험료도 20년이면 신형 국산 중형차 한 대 값입니다. ${who}님은 그만큼 큰돈을, 차 한 대가 아니라 <b style="color:#e6c877">'내일의 나와 가족'</b>을 지키는 데 쓰기로 결정하셨습니다. 그래서 더 소중한 선택입니다.</p>
    </section>
    <section>
      <h2>${who}님의 보장 한눈에</h2>
      <div class="policy">${infoHtml}${coverageHtml}${!infoHtml && !coverageHtml ? '<div class="empty">상세 보장은 동봉된 증권을 확인해 주세요.</div>' : ''}</div>
      <span class="foot-note">병원 진료·입원·수술을 받으셨다면 가장 먼저 저에게 연락 주세요. 보험금 청구는 <b style="color:#64748b">사고일로부터 3년</b> — 영수증은 꼭 보관하세요.</span>
    </section>
    <section class="refer">
      <div class="txt">
        <h3>아끼는 분일수록, 꼭 소개해 주세요</h3>
        <p class="story">친한 분이 <b>500만원만 빌려달라</b>고 하면, 드릴 수는 있어도 '언제 받지…', '혹시 사이가 틀어지면…' 걱정이 앞섭니다. 하지만 <b>소개는 다릅니다.</b> 연락처만 주시면 제가 먼저 <b>보장을 점검해 새는 돈을 줄여 드리고</b>, 만약의 순간엔 <b>보험이 대신 도와</b>드립니다. 내 돈을 빌려주지 않고도 소중한 분을 <b>가장 확실하게 지키는 방법</b> — 그래서 아끼는 분일수록 꼭 소개해 주셔야 합니다.</p>
        <div class="lines">
          <div class="line">성함<span></span>연락처<span></span></div>
          <div class="line">성함<span></span>연락처<span></span></div>
        </div>
      </div>
      ${input.referralQr ? `<div class="qr"><img src="${input.referralQr}" alt="소개 신청 QR"/><small>휴대폰 카메라로 찍으면<br/>바로 소개 신청</small></div>` : ''}
    </section>
  </div>
  <div class="fc">
    <div class="who"><b>${fcName}</b><span>${fcTitle} · SJ INVEST</span>${fcPhone ? `<div>☎ ${fcPhone}</div>` : ''}</div>
    <div class="sign">${fmtDate(input.issuedOn)}<b>담당 설계사 ${fcName} 드림</b></div>
  </div>
</div></body></html>`
}
