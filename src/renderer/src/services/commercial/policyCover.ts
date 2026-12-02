/**
 * 증권 안내서(보장 제안서) — 증권 전달 때 고객에게 함께 드리는 A4 6페이지 책자.
 *
 * 목적(대표 지시): 고객이 읽고 ① 보험의 필요성·경각심을 느끼고 ② 담당 설계사를 믿고
 * ③ 아끼는 사람을 소개하고 싶어지게. 순수 함수로 HTML 문자열을 만든다 — 화면 미리보기
 * (iframe srcDoc)와 인쇄/PDF 저장이 같은 결과물을 쓰도록.
 *
 * 화법 컨셉: 나이대별 실제 사례 → 치료비 '그 다음'의 생활비 공백 → 보험료는 매일
 * 작아 보여도 20년이면 큰 결정 → 소중한 사람일수록 소개(돈 빌려주기보다 확실한 도움).
 *
 * 통계·금액은 '예시'로 표기한다(과장 광고 방지). 사은품·수익 보장 표현은 넣지 않는다.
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

function won(n: number): string {
  return n.toLocaleString('ko-KR')
}

/** "월 198,000원" → 198000. 못 읽으면 null. */
function parseWon(s?: string): number | null {
  if (!s) return null
  const n = Number(s.replace(/[^0-9]/g, ''))
  return Number.isFinite(n) && n > 0 ? n : null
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
  const issued = fmtDate(input.issuedOn)

  const prem = parseWon(input.monthlyPremium)
  const total20Man = prem ? Math.round((prem * 12 * 20) / 10000) : null
  const dailyWon = prem ? Math.round((prem * 12) / 365) : null
  const reframeBig = total20Man ? `${won(total20Man)}만원` : '중형차 한 대'
  const reframeSub = prem
    ? `하루 약 ${won(dailyWon as number)}원 · 20년이면 약 ${won(total20Man as number)}만원`
    : '매일 조금씩이라 작아 보여도'

  const pageFoot = (n: number): string =>
    `<footer class="pf"><span>SJ INVEST · ${who}님 보장 안내서</span><span>${n} / 7</span></footer>`
  const pageHead = `<header class="ph"><span class="brand2">SJ INVEST</span><span class="phr">WEALTH · INSURANCE · FUTURE</span></header>`

  // ── 1. 표지 ──
  const page1 = `<div class="page cover">
    <div class="cover-top"><span class="brand2">SJ INVEST</span><span class="phr">WEALTH · INSURANCE · FUTURE</span></div>
    <div class="cover-mid">
      <div class="eyebrow">보장 안내서 · POLICY GUIDE</div>
      <h1><em>${who}</em>님의<br/>든든한 내일을 위한 약속</h1>
      <p class="cover-msg">${msg}</p>
    </div>
    <div class="cover-bot">
      <div><small>발행일</small><b>${issued}</b></div>
      <div><small>담당 설계사</small><b>${fcName} · ${fcTitle}</b></div>
    </div>
  </div>`

  // ── 2. 대표 인사말 ──
  const pageCeo = `<div class="page">${pageHead}
    <div class="pc ceo">
      <div class="eyebrow2">대표 인사말 · CEO'S MESSAGE</div>
      <div class="ceo-quote">&ldquo;</div>
      <div class="ceo-body">
        <p>${who}님, 보험을 가입하셨다는 것은 앞으로 발생할 수 있는 경제적인 위험에 대비하기 위해 소중한 자산을 투자하셨다는 의미입니다.</p>
        <p>저는 ${who}님께서 매달 납입하시는 보험료를 결코 작은 돈이라고 생각하지 않습니다. 그 돈은 ${who}님께서 가족을 위해, 미래를 위해, 매일 열심히 일해서 만들어낸 소중한 돈입니다.</p>
        <p>그렇기 때문에 보험은 단순히 가입하는 것으로 끝나서는 안 됩니다. 왜 가지고 있는지, 언제 사용할 수 있는지, 실제로 문제가 발생했을 때 얼마나 도움을 받을 수 있는지 정확히 알고 계셔야 합니다.</p>
        <p>${who}님께서 보험을 사용해야 하는 순간, 제대로 활용하실 수 있도록 끝까지 함께하겠습니다.</p>
        <p class="ceo-highlight">보험의 시작은 가입이지만,<br/>보험의 가치는 필요한 순간에 증명됩니다.</p>
      </div>
      <div class="ceo-sign"><span>SJ INVEST</span><b>총괄대표 김세종</b></div>
    </div>
    ${pageFoot(2)}
  </div>`

  // ── 3. 경각심(나이대별) ──
  const page2 = `<div class="page">${pageHead}
    <div class="pc">
      <div class="lead-num">01</div>
      <h2>요즘, 내 또래에게<br/>실제로 일어나는 일</h2>
      <p class="lead">건강은 멀리 있는 남의 이야기 같지만, 실제로는 <b>누구에게나 순서대로</b> 찾아옵니다. 나이대별로 많이 겪는 일을 정리했습니다.</p>
      <table class="ages">
        <thead><tr><th>나이대</th><th>자주 생기는 일</th><th>많이 하는 수술·치료</th><th>치료비(예시)</th></tr></thead>
        <tbody>
          <tr><td class="age">30대</td><td>사고·골절, 갑상선 결절, (여성)유방·자궁 질환</td><td>맹장·담낭·갑상선 수술</td><td class="cost">수백만원</td></tr>
          <tr><td class="age">40대</td><td>디스크·관절, 위·대장 용종, 조기암 발견</td><td>내시경 절제·디스크 수술</td><td class="cost">수백~천만원</td></tr>
          <tr><td class="age">50대</td><td>암(위·대장·폐·유방), 심장·뇌혈관 질환</td><td>암 수술·스텐트 시술·백내장</td><td class="cost">수천만원대도</td></tr>
          <tr><td class="age">60대+</td><td>뇌졸중, 무릎·고관절 퇴행, 암 재발</td><td>인공관절 수술·장기 치료·간병</td><td class="cost">치료+간병 장기화</td></tr>
        </tbody>
      </table>
      <span class="foot-note">※ 금액은 상황·본인부담·병원에 따라 달라지는 예시입니다. 실제 보장은 가입하신 증권 기준입니다.</span>
      <div class="pullbox">
        <b>“나는 아직 괜찮다”</b>
        <p>가장 위험한 생각입니다. 사고와 질병은 예고 없이 오고, 준비는 <b>건강할 때만</b> 할 수 있습니다. ${who}님은 이미 그 준비를 마치셨습니다.</p>
      </div>
    </div>
    ${pageFoot(3)}
  </div>`

  // ── 3. 치료비 '그 다음' (공백/생활비) ──
  const page3 = `<div class="page">${pageHead}
    <div class="pc">
      <div class="lead-num">02</div>
      <h2>진짜 무서운 건,<br/>치료비 '그 다음'입니다</h2>
      <p class="lead">큰 병은 병원비로 끝나지 않습니다. 일을 쉬는 동안 <b>월급은 멈추고 생활비는 그대로</b> — 통장은 '마이너스'가 됩니다.</p>
      <div class="scenario">
        <div class="sc-title">예를 들어, 큰 수술을 한 번 하면</div>
        <div class="sc-rows">
          <div class="sc-row"><span>수술·입원 치료비</span><b>약 1,500만원</b></div>
          <div class="sc-row"><span>회복 2~3개월, 일을 쉬는 동안 생활비</span><b>약 600만원</b></div>
          <div class="sc-row minus"><span>그 사이 모아둔 저축은</span><b>빠르게 소진</b></div>
          <div class="sc-sum"><span>가정에 실제로 오는 충격</span><b>2,000만원 +</b></div>
        </div>
        <div class="sc-note">예시 금액 — 중요한 건 '치료비'보다 '소득이 끊긴 공백'입니다.</div>
      </div>
      <h3 class="mini">보험이 있으면, 이렇게 달라집니다</h3>
      <ul class="cope">
        <li><b>진단비·수술비</b>가 목돈으로 나와 치료비 부담을 덜어 줍니다.</li>
        <li><b>입원일당</b>이 쉬는 동안의 생활비 공백을 메워 줍니다.</li>
        <li>저축을 깨지 않아도 되니, <b>회복 뒤의 삶</b>이 흔들리지 않습니다.</li>
        <li>'어떻게 버틸까'가 아니라 <b>'이미 준비돼 있다'</b>가 됩니다.</li>
      </ul>
    </div>
    ${pageFoot(4)}
  </div>`

  // ── 4. 보험료 리프레임 ──
  const page4 = `<div class="page">${pageHead}
    <div class="pc">
      <div class="lead-num">03</div>
      <h2>매일 조금씩,<br/>사실은 '큰 결정'입니다</h2>
      <p class="lead">보험료는 날마다 나뉘어 나가서 작게 느껴집니다. 그런데 모으면 결코 작은 돈이 아닙니다.</p>
      <div class="bignum">
        <div class="bn-main">${reframeBig}</div>
        <div class="bn-sub">${reframeSub}</div>
      </div>
      <div class="compare">
        <div class="cmp car">
          <div class="cmp-h">이 돈으로 살 수 있는 것</div>
          <b>신형 국산 중형차 한 대</b>
          <p>타다가 시간이 지나면 값이 떨어지고, 언젠가 폐차됩니다.</p>
        </div>
        <div class="cmp ins">
          <div class="cmp-h">이 돈이 지키는 것</div>
          <b>나와 가족의 '일상'</b>
          <p>아플 때 치료받을 자유, 쉬어도 무너지지 않는 생활 — 돈으로 바꿀 수 없는 것입니다.</p>
        </div>
      </div>
      <p class="closing">${who}님은 이 큰돈을, 차 한 대가 아니라 <b>'내일의 나와 가족'</b>을 지키는 데 쓰기로 결정하셨습니다. 그래서 더 소중한 선택입니다.</p>
    </div>
    ${pageFoot(5)}
  </div>`

  // ── 5. 내 보장 요약 + 청구 안내 ──
  const page5 = `<div class="page">${pageHead}
    <div class="pc">
      <div class="lead-num">04</div>
      <h2>${who}님의 보장, 한눈에</h2>
      <p class="lead">오늘 준비하신 보장입니다. 자세한 내용은 동봉된 증권을 함께 보관해 주세요.</p>
      <div class="policy">${infoHtml}${coverageHtml}${!infoHtml && !coverageHtml ? '<div class="empty">상세 보장은 동봉된 증권을 확인해 주세요.</div>' : ''}</div>
      <h3 class="mini">이럴 땐 꼭 저에게 먼저 연락 주세요</h3>
      <ul class="call">
        <li><b>병원 진료·입원·수술</b>을 받으셨을 때 — 받을 수 있는 보험금을 빠짐없이 챙겨 드립니다.</li>
        <li><b>보험금 청구</b>는 사고일로부터 <b>3년</b>이 지나면 받기 어렵습니다 — 영수증은 버리지 마세요.</li>
        <li><b>주소·연락처·계좌</b>가 바뀌었을 때 — 중요한 안내를 놓치지 않도록.</li>
        <li><b>가족 보장</b>이나 <b>다른 보험</b>이 궁금할 때 — 중복·빈틈을 무료로 점검해 드립니다.</li>
      </ul>
      <div class="pullbox soft">
        <b>증권은 '약속서'입니다</b>
        <p>가족이 아는 곳에 꼭 보관해 주세요. 무슨 일이 생겼을 때, 가장 먼저 찾게 되는 서류입니다.</p>
      </div>
    </div>
    ${pageFoot(6)}
  </div>`

  // ── 6. 소개 + 서명 ──
  const page6 = `<div class="page">${pageHead}
    <div class="pc">
      <div class="lead-num">05</div>
      <h2>아끼는 분일수록,<br/>꼭 소개해 주세요</h2>
      <p class="story">친한 분이 <b>500만원만 빌려달라</b>고 하면, 드릴 수는 있어도 '언제 받지…', '혹시 사이가 틀어지면…' 걱정이 앞섭니다. 하지만 <b>소개는 다릅니다.</b></p>
      <p class="story">연락처만 주시면 제가 먼저 <b>보장을 점검해 새는 돈을 줄여 드리고</b>, 만약의 순간엔 <b>보험이 대신 도와</b>드립니다. 내 돈을 빌려주지 않고도, 소중한 분을 <b>가장 확실하게 지킬 수 있는 방법</b>입니다. 그래서 아끼는 분일수록 꼭 소개해 주셔야 합니다.</p>
      <div class="refer">
        <div class="txt">
          <h3>소개해 주실 분</h3>
          <p class="refer-p">가족·친구·동료 중 보험이 걱정되는 분을 적어 주세요. ${who}님께 드린 것과 똑같은 정성으로, 부담 없이 꼼꼼하게 점검해 드리겠습니다.</p>
          <div class="lines">
            <div class="line">성함<span></span>연락처<span></span></div>
            <div class="line">성함<span></span>연락처<span></span></div>
            <div class="line">성함<span></span>연락처<span></span></div>
            <div class="line">성함<span></span>연락처<span></span></div>
          </div>
        </div>
        ${input.referralQr ? `<div class="qr"><img src="${input.referralQr}" alt="소개 신청 QR"/><small>휴대폰 카메라로 찍으면<br/>바로 소개 신청</small></div>` : ''}
      </div>
      <div class="fc">
        <div class="who"><b>${fcName}</b><span>${fcTitle} · SJ INVEST</span>${fcPhone ? `<div>☎ ${fcPhone}</div>` : ''}</div>
        <div class="sign">${issued}<b>담당 설계사 ${fcName} 드림</b></div>
      </div>
    </div>
    ${pageFoot(7)}
  </div>`

  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"/>
<title>${who}님 보장 안내서</title>
<style>
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  html, body { margin: 0; padding: 0; background: #e9edf3; }
  body { font-family: 'Pretendard', 'Apple SD Gothic Neo', 'Malgun Gothic', 'Noto Sans KR', sans-serif; color: #0e1e3a; }
  .page { width: 210mm; height: 297mm; margin: 0 auto; background: #fff; position: relative; overflow: hidden; display: flex; flex-direction: column; page-break-after: always; }
  .page:last-child { page-break-after: auto; }

  .ph { display: flex; justify-content: space-between; align-items: baseline; padding: 10mm 16mm 4mm; border-bottom: 0.3mm solid #e7ecf3; }
  .brand2 { font-size: 11pt; letter-spacing: 0.22em; color: #0e1e3a; font-weight: 800; }
  .phr { font-size: 7.5pt; letter-spacing: 0.18em; color: #94a3b8; font-weight: 600; }
  .pf { margin-top: auto; display: flex; justify-content: space-between; align-items: center; padding: 4mm 16mm 10mm; font-size: 7.5pt; color: #94a3b8; border-top: 0.3mm solid #e7ecf3; }
  .pc { padding: 9mm 16mm 0; flex: 1; display: flex; flex-direction: column; }

  .lead-num { font-size: 13pt; font-weight: 800; color: #c6982f; letter-spacing: 0.1em; margin-bottom: 1mm; }
  h2 { margin: 0; font-size: 22pt; line-height: 1.26; font-weight: 800; letter-spacing: -0.02em; }
  h3.mini { margin: 6mm 0 2.5mm; font-size: 12.5pt; font-weight: 800; display: flex; align-items: center; gap: 2mm; }
  h3.mini:before { content: ''; width: 1.4mm; height: 4.4mm; background: #c6982f; border-radius: 1mm; }
  .lead { margin: 3.5mm 0 5mm; font-size: 11pt; line-height: 1.7; color: #475569; }
  .lead b, .story b, .closing b, .cope b, .call b, .sc-note b, .pullbox b { color: #0e1e3a; }

  /* 표지 */
  .cover { background: radial-gradient(130% 90% at 100% 0, #1b3a6b 0%, #0e1e3a 60%); color: #fff; padding: 18mm 18mm 16mm; }
  .cover-top { display: flex; justify-content: space-between; align-items: baseline; }
  .cover .brand2 { color: #e6c877; }
  .cover .phr { color: rgba(255,255,255,0.6); }
  .cover-mid { margin-top: auto; margin-bottom: auto; }
  .eyebrow { font-size: 10pt; letter-spacing: 0.3em; color: #e6c877; font-weight: 700; margin-bottom: 7mm; }
  .cover h1 { margin: 0; font-size: 34pt; line-height: 1.3; font-weight: 800; letter-spacing: -0.02em; }
  .cover h1 em { font-style: normal; color: #e6c877; }
  .cover-msg { margin: 9mm 0 0; font-size: 11.5pt; line-height: 1.85; color: rgba(255,255,255,0.9); max-width: 150mm; }
  .cover-bot { display: flex; gap: 14mm; padding-top: 7mm; border-top: 0.4mm solid rgba(230,200,119,0.4); }
  .cover-bot small { display: block; font-size: 8.5pt; color: rgba(255,255,255,0.55); margin-bottom: 1.5mm; letter-spacing: 0.05em; }
  .cover-bot b { font-size: 11.5pt; color: #fff; font-weight: 700; }

  /* 대표 인사말 */
  .pc.ceo { justify-content: center; padding-top: 0; }
  .eyebrow2 { font-size: 10pt; letter-spacing: 0.26em; color: #c6982f; font-weight: 700; margin-bottom: 2mm; }
  .ceo-quote { font-family: Georgia, 'Times New Roman', serif; font-size: 44pt; line-height: 0.5; color: #e6c877; margin-bottom: 3mm; }
  .ceo-body p { margin: 0 0 5mm; font-size: 12pt; line-height: 1.95; color: #334155; letter-spacing: -0.01em; }
  .ceo-highlight { font-size: 14pt; font-weight: 800; color: #0e1e3a; line-height: 1.6; border-left: 1.4mm solid #c6982f; padding-left: 5mm; margin-top: 7mm; }
  .ceo-sign { margin-top: 9mm; text-align: right; }
  .ceo-sign span { display: block; font-size: 9pt; letter-spacing: 0.2em; color: #94a3b8; font-weight: 700; margin-bottom: 1mm; }
  .ceo-sign b { font-size: 14pt; color: #0e1e3a; font-weight: 800; }

  /* 나이대 표 */
  .ages { width: 100%; border-collapse: collapse; }
  .ages th, .ages td { border-bottom: 0.2mm solid #e7ecf3; padding: 3mm 2.5mm; text-align: left; vertical-align: top; font-size: 10pt; line-height: 1.45; }
  .ages th { color: #64748b; font-weight: 700; font-size: 8.8pt; background: #f7f9fc; }
  .ages .age { color: #b0821f; font-weight: 800; white-space: nowrap; }
  .ages td.cost { color: #b4231f; font-weight: 700; white-space: nowrap; }
  .foot-note { display: block; margin-top: 2.5mm; font-size: 8pt; color: #94a3b8; line-height: 1.5; }

  .pullbox { margin-top: auto; background: #f7f9fc; border-left: 1.2mm solid #c6982f; border-radius: 0 3mm 3mm 0; padding: 5mm 6mm; }
  .pullbox.soft { background: #fdf7ea; border-left-color: #e6c877; }
  .pullbox > b { display: block; font-size: 13pt; font-weight: 800; margin-bottom: 2mm; }
  .pullbox p { margin: 0; font-size: 10pt; line-height: 1.7; color: #475569; }

  /* 시나리오 */
  .scenario { border: 0.4mm solid #e7ecf3; border-radius: 4mm; overflow: hidden; }
  .sc-title { background: #0e1e3a; color: #fff; padding: 3.5mm 5mm; font-size: 11pt; font-weight: 700; }
  .sc-rows { padding: 2mm 5mm; }
  .sc-row { display: flex; justify-content: space-between; align-items: center; padding: 2.8mm 0; border-bottom: 0.2mm dashed #e7ecf3; font-size: 10.5pt; }
  .sc-row span { color: #475569; }
  .sc-row b { color: #0e1e3a; font-weight: 700; }
  .sc-row.minus b { color: #b4231f; }
  .sc-sum { display: flex; justify-content: space-between; align-items: center; padding: 3.5mm 5mm; margin: 1mm -5mm 0; background: #fff5f4; }
  .sc-sum span { font-weight: 700; color: #0e1e3a; font-size: 10.5pt; }
  .sc-sum b { font-size: 15pt; font-weight: 800; color: #b4231f; }
  .sc-note { padding: 0 5mm 4mm; font-size: 8.5pt; color: #94a3b8; }
  .cope { margin: 0; padding: 0; list-style: none; display: grid; gap: 3mm; }
  .cope li { font-size: 10.5pt; line-height: 1.55; padding-left: 6mm; position: relative; color: #334155; }
  .cope li:before { content: '✓'; position: absolute; left: 0; color: #059669; font-weight: 800; }

  /* 리프레임 */
  .bignum { background: linear-gradient(120deg, #0e1e3a, #1b3a6b); color: #fff; border-radius: 4mm; padding: 11mm 6mm; text-align: center; margin-bottom: 6mm; }
  .bn-main { font-size: 40pt; font-weight: 800; color: #e6c877; line-height: 1.1; letter-spacing: -0.02em; }
  .bn-sub { margin-top: 3mm; font-size: 11pt; color: rgba(255,255,255,0.82); }
  .compare { display: grid; grid-template-columns: 1fr 1fr; gap: 4mm; }
  .cmp { border: 0.4mm solid #e7ecf3; border-radius: 4mm; padding: 5mm; }
  .cmp.ins { border-color: #e6c877; background: #fdf7ea; }
  .cmp-h { font-size: 9pt; color: #94a3b8; font-weight: 700; letter-spacing: 0.03em; margin-bottom: 2.5mm; }
  .cmp.ins .cmp-h { color: #b0821f; }
  .cmp b { font-size: 13.5pt; font-weight: 800; display: block; margin-bottom: 2.5mm; }
  .cmp p { margin: 0; font-size: 9.5pt; line-height: 1.6; color: #475569; }
  .closing { margin: 6mm 0 0; font-size: 11.5pt; line-height: 1.8; color: #334155; }

  /* 보장 */
  .policy { border: 0.4mm solid #0e1e3a; border-radius: 3mm; padding: 5mm 5.5mm; display: grid; grid-template-columns: 1fr 1fr; gap: 2.5mm 7mm; }
  .kv { display: flex; gap: 3mm; font-size: 11pt; border-bottom: 0.2mm dashed #dfe5ee; padding-bottom: 1.6mm; }
  .kv span { color: #64748b; width: 20mm; flex-shrink: 0; }
  .cov { grid-column: 1 / -1; margin: 1.5mm 0 0; padding: 0; list-style: none; display: grid; grid-template-columns: 1fr 1fr; gap: 2mm 7mm; }
  .cov li { font-size: 10.5pt; padding-left: 5mm; position: relative; }
  .cov li:before { content: '✓'; position: absolute; left: 0; color: #059669; font-weight: 800; }
  .empty { grid-column: 1 / -1; font-size: 10pt; color: #94a3b8; }
  .call { margin: 0; padding: 0; list-style: none; display: grid; gap: 3mm; }
  .call li { font-size: 10.5pt; line-height: 1.55; padding-left: 6mm; position: relative; color: #334155; }
  .call li:before { content: '☎'; position: absolute; left: 0; color: #c6982f; }

  /* 소개 */
  .story { margin: 0 0 4mm; font-size: 12pt; line-height: 1.85; color: #334155; }
  .refer { margin-top: 2mm; background: #fdf7ea; border: 0.4mm solid #e6c877; border-radius: 4mm; padding: 6mm; display: flex; gap: 6mm; align-items: stretch; }
  .refer .txt { flex: 1; }
  .refer h3 { margin: 0 0 2mm; font-size: 13pt; font-weight: 800; color: #6b5216; }
  .refer-p { margin: 0 0 4mm; font-size: 9.8pt; line-height: 1.65; color: #4a3b12; }
  .lines { display: grid; gap: 4mm; }
  .line { display: flex; gap: 3mm; font-size: 9.5pt; color: #8a6a1e; align-items: flex-end; }
  .line span { flex: 1; border-bottom: 0.25mm solid #c6982f; height: 5mm; }
  .qr { width: 34mm; text-align: center; display: flex; flex-direction: column; align-items: center; justify-content: center; }
  .qr img { width: 31mm; height: 31mm; border-radius: 2mm; background: #fff; padding: 1mm; border: 0.3mm solid #e6c877; }
  .qr small { margin-top: 1.5mm; font-size: 7.8pt; color: #6b5216; line-height: 1.35; }
  .fc { margin-top: 7mm; display: flex; align-items: center; justify-content: space-between; padding-top: 5mm; border-top: 0.3mm solid #dfe5ee; }
  .fc .who b { font-size: 14pt; }
  .fc .who span { font-size: 9.5pt; color: #64748b; margin-left: 2mm; }
  .fc .who div { font-size: 11pt; margin-top: 1.5mm; font-weight: 700; color: #1b3a6b; }
  .fc .sign { text-align: right; font-size: 9.5pt; color: #64748b; line-height: 1.7; }
  .fc .sign b { display: block; font-size: 11.5pt; color: #0e1e3a; }

  @media screen { body { padding: 6mm 0; } .page { box-shadow: 0 2mm 8mm rgba(14,30,58,0.18); margin-bottom: 6mm; } }
  @media print { html, body { background: #fff; } body { padding: 0; } .page { box-shadow: none; margin: 0; } }
</style></head>
<body>${page1}${pageCeo}${page2}${page3}${page4}${page5}${page6}</body></html>`
}
