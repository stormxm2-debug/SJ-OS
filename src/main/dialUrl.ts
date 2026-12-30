/**
 * 전화 링크(tel:) 검사 — 화면의 전화번호를 눌렀을 때 이 PC 에 연결된 전화 프로그램으로 넘길 주소를 만든다.
 *
 * SECURITY: 화면이 준 주소를 그대로 넘기지 않는다. 전화번호 모양(숫자 8~15자리, 맨 앞 + 하나)인지 보고
 * 숫자만으로 주소를 새로 만든다. 가려진 번호(*)·글자가 섞인 주소·다른 프로토콜은 null.
 */
export function dialUrl(url: string): string | null {
  const m = /^tel:((?:[\d+().-]|%20| )+)$/i.exec(url)
  const phone = m ? m[1].replace(/%20|[ ().-]/g, '') : ''
  return /^\+?\d{8,15}$/.test(phone) ? `tel:${phone}` : null
}
