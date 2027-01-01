import { BRAND } from '@renderer/brand/brand'
import PublicPage from '@renderer/components/public-page/PublicPage'
import { COMPANY_INFO, isPrivacyPolicyReady, type CompanyInfo } from '@shared/legal/companyInfo'
import { buildPrivacyPolicy, type PolicyTable } from '@shared/legal/privacyPolicy'

/** 휴대폰에서도 읽히게, 표의 한 줄을 제목 달린 묶음 하나로 보여 준다. */
function PolicyRows({ table }: { table: PolicyTable }): JSX.Element {
  const [, ...labels] = table.head
  return (
    <div className="divide-y divide-[#e2e8f0] border-y border-[#e2e8f0]">
      {table.rows.map(([name, ...cells]) => (
        <div key={name} className="py-3">
          <h3 className="text-[15px] font-bold text-[#0e1e3a]">{name}</h3>
          <dl className="mt-1 space-y-1">
            {cells.map((cell, i) => (
              <div key={labels[i]} className="grid grid-cols-[88px_minmax(0,1fr)] gap-2 text-[15px] leading-relaxed">
                <dt className="text-[#475569]">{labels[i]}</dt>
                <dd className="text-[#334155]">{cell}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  )
}

/** 개인정보 처리방침(?privacy=1) — 로그인 없이 누구나 연다. 본문은 @shared/legal/privacyPolicy. */
export default function PrivacyPolicyPage({ info = COMPANY_INFO }: { info?: CompanyInfo }): JSX.Element {
  if (!BRAND.isDefault || !isPrivacyPolicyReady(info)) {
    return (
      <PublicPage title="개인정보 처리방침" testId="privacy-not-ready">
        <p className="text-[15px] leading-relaxed text-[#334155]">처리방침을 준비하고 있습니다. 궁금하신 점은 담당 설계사에게 물어봐 주세요.</p>
      </PublicPage>
    )
  }
  return (
    <PublicPage title="개인정보 처리방침" lead={`${info.legalName}에서 고객과 직원의 개인정보를 다루는 방법입니다.`} facts={[`시행일 ${info.effectiveOn}`]} testId="privacy-policy">
      <div className="space-y-4">
        {buildPrivacyPolicy(info).map((section) => (
          <section key={section.title} className="rounded-2xl border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a]">
            <h2 className="mb-3 text-[17px] font-bold">{section.title}</h2>
            {section.table ? <PolicyRows table={section.table} /> : null}
            {section.paragraphs?.map((text) => (
              <p key={text} className="mt-3 text-[15px] leading-relaxed text-[#334155] first:mt-0">
                {text}
              </p>
            ))}
            {section.items ? (
              <ul className="list-disc space-y-1.5 pl-5 text-[15px] leading-relaxed text-[#334155]">
                {section.items.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            ) : null}
          </section>
        ))}
      </div>
    </PublicPage>
  )
}
