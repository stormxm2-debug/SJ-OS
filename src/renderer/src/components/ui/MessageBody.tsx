/** 아주 가벼운 마크다운 표시 — 제목·목록·굵게만. 나머지는 줄바꿈 그대로. */
function renderInline(text: string, key: string): JSX.Element {
  const parts = text.split(/(\*\*[^*]+\*\*)/g)
  return (
    <span key={key}>
      {parts.map((p, i) => (p.startsWith('**') && p.endsWith('**') && p.length > 4 ? <b key={i} className="font-extrabold text-[#0e1e3a]">{p.slice(2, -2)}</b> : <span key={i}>{p}</span>))}
    </span>
  )
}
export default function MessageBody({ text }: { text: string }): JSX.Element {
  const lines = text.replace(/\r/g, '').split('\n')
  // ``` 코드 블록(기획서의 화면 그림)은 칸이 어긋나지 않게 고정폭으로 묶어 보여 준다.
  let inCode = false
  const codeLine: boolean[] = lines.map((l) => {
    if (/^\s*```/.test(l)) {
      inCode = !inCode
      return false
    }
    return inCode
  })
  return (
    <div className="space-y-1 text-[14.5px] leading-relaxed text-[#334155]">
      {lines.map((raw, i) => {
        if (/^\s*```/.test(raw)) return null
        if (codeLine[i]) return <div key={i} className="!mt-0 overflow-x-auto whitespace-pre bg-[#f1f5f9] px-2 font-mono text-[13.5px] leading-snug text-[#0e1e3a]">{raw || ' '}</div>
        const line = raw.trimEnd()
        if (!line.trim()) return <div key={i} className="h-1" />
        const h = line.match(/^(#{1,4})\s+(.*)$/)
        if (h) return <div key={i} className="pt-1 text-[14px] font-extrabold text-[#0e1e3a]">{renderInline(h[2], `h${i}`)}</div>
        const li = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/)
        if (li) {
          const box = li[1].match(/^\[( |x|X)\]\s+/)
          const mark = box ? (box[1] === ' ' ? '☐' : '☑') : line.trim().match(/^(\d+[.)])/)?.[1] ?? '•'
          return (
            <div key={i} className="flex gap-1.5 pl-1">
              <span className="shrink-0 font-bold text-[#64748b]">{mark}</span>
              <span className="min-w-0 flex-1 break-words">{renderInline(box ? li[1].slice(box[0].length) : li[1], `l${i}`)}</span>
            </div>
          )
        }
        if (/^\s*\|.*\|\s*$/.test(line)) return <div key={i} className="overflow-x-auto whitespace-pre font-mono text-[13.5px] text-[#334155]">{line}</div>
        if (/^\s*-{3,}\s*$/.test(line)) return <div key={i} className="my-1 border-t border-[#e2e8f0]" />
        return <p key={i} className="break-words">{renderInline(line, `p${i}`)}</p>
      })}
    </div>
  )
}
