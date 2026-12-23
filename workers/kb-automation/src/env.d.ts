// 앱(렌더러) 코드가 쓰는 Vite 에셋 임포트(`...?url`)를 워커 tsconfig 에서도 인식하기 위한 선언.
// (재사용하는 registrationConsentForm → claimFormFill → pdfFill 타입 체인에 필요)
declare module '*?url' {
  const url: string
  export default url
}
