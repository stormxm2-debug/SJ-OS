import { BRAND, BRAND_SHORT } from '@renderer/brand/brand'
import { useEffect, useState } from 'react'
import { BellRing, CheckCircle2, AlertTriangle, Loader2, Monitor, Send } from 'lucide-react'
import Card from '@renderer/components/ui/Card'
import { MAP_NAVS, toggleMapNav, useCheckedMapNavs } from '@renderer/components/ui/mapNavPrefs'
import { isElectronRuntime, useIsMobile } from '@renderer/navigation/appTarget'
import { ensureWebPushSubscription, sendTestPush, webPushSupported } from '@renderer/services/push/webPush'
import { getNotifySeconds, setNotifySeconds, NOTIFY_SECONDS_OPTIONS, notifySecondsLabel } from '@renderer/services/push/notifyPrefs'

/**
 * 알림·지도 설정 — 지도 버튼 고르기 + 알림 켜기 + 알림 테스트 + 기기별(PC·폰) 알림 켜는 방법.
 *
 *  · 알림 켜기: OS 알림 권한 요청 → 허용되면 이 기기를 서버 알림(웹 푸시) 대상으로 등록.
 *  · 알림 테스트: ① 이 화면에서 바로 OS 알림을 띄워 "이 기기에서 알림이 보이는지" 확인
 *                 ② 서버를 거쳐 내 계정에 등록된 모든 기기(폰·PC 브라우저)로 시험 발송.
 *  · PC 앱(Electron)은 웹 푸시를 받을 수 없어, 앱이 켜져 있는 동안만 알림이 뜬다.
 *    앱을 닫아도 받으려면 크롬/엣지에서 사이트를 열고 알림을 켜야 한다 — 화면에서 안내.
 */

type Perm = NotificationPermission | 'unsupported'

function readPerm(): Perm {
  try {
    return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission
  } catch {
    return 'unsupported'
  }
}

function isIOS(): boolean {
  return /iphone|ipad|ipod/i.test(navigator.userAgent)
}

function isStandalone(): boolean {
  try {
    return window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true
  } catch {
    return false
  }
}

/** 이 기기에서 바로 OS 알림을 띄운다 (안드로이드 크롬은 서비스워커로만 띄울 수 있다). */
async function showLocalTest(): Promise<boolean> {
  const title = `${BRAND_SHORT} 알림 테스트 (이 기기)`
  const body = '이 알림이 보이면 이 기기에서 알림이 정상입니다.'
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration()
      if (reg) {
        const tag = `local-test-${Date.now()}`
        const sec = getNotifySeconds()
        const phone = /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent)
        await reg.showNotification(title, { body, tag, icon: '/sj-icon-512.png', requireInteraction: phone || sec === 0 })
        if (sec > 0 && !phone) {
          window.setTimeout(() => {
            void reg.getNotifications({ tag }).then((list) => list.forEach((n) => n.close()))
          }, sec * 1000)
        }
        return true
      }
    }
    const sec = getNotifySeconds()
    const n = new Notification(title, { body, requireInteraction: sec === 0 })
    if (sec > 0) window.setTimeout(() => n.close(), sec * 1000)
    return true
  } catch {
    return false
  }
}

export default function NotificationSettingsPage(): JSX.Element {
  const electron = isElectronRuntime()
  const mobile = useIsMobile()
  const ios = isIOS()
  const [perm, setPerm] = useState<Perm>(() => readPerm())
  const [busy, setBusy] = useState<'enable' | 'test' | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [seconds, setSeconds] = useState<number>(() => getNotifySeconds())
  const pickSeconds = (sec: number): void => {
    setNotifySeconds(sec)
    setSeconds(sec)
  }

  // 다른 탭/설정에서 권한을 바꾸고 돌아오면 반영
  useEffect(() => {
    const onFocus = (): void => setPerm(readPerm())
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  const canWebPush = !electron && webPushSupported()

  const enable = async (): Promise<void> => {
    setBusy('enable')
    setMsg(null)
    try {
      const p = typeof Notification === 'undefined' ? 'unsupported' : await Notification.requestPermission()
      setPerm(p)
      if (p !== 'granted') {
        setMsg({
          ok: false,
          text: p === 'denied' ? '알림이 차단돼 있습니다. 아래 "알림 켜는 방법"대로 차단을 풀어 주세요.' : '이 기기·브라우저는 알림을 지원하지 않습니다.'
        })
        return
      }
      if (canWebPush) {
        const r = await ensureWebPushSubscription()
        setMsg(
          r.ok
            ? { ok: true, text: '알림이 켜졌습니다. 이제 [알림 테스트]를 눌러 확인해 보세요.' }
            : r.reason === 'timeout'
              ? { ok: false, text: '서버 등록 응답이 없어 시간 초과로 멈췄습니다. 잠시 후 [알림 켜기]를 다시 눌러 주세요.' }
              : { ok: false, text: '알림 권한은 켜졌지만 서버 등록에 실패했습니다. 로그인 상태를 확인하고 다시 눌러 주세요.' }
        )
      } else {
        setMsg({ ok: true, text: '알림이 켜졌습니다. [알림 테스트]로 확인해 보세요.' })
      }
    } finally {
      setBusy(null)
    }
  }

  const test = async (): Promise<void> => {
    setBusy('test')
    setMsg(null)
    try {
      if (readPerm() !== 'granted') {
        setMsg({ ok: false, text: '먼저 [알림 켜기]를 눌러 알림을 허용해 주세요.' })
        return
      }
      const local = await showLocalTest()
      if (!canWebPush) {
        setMsg(
          local
            ? {
                ok: true,
                text: 'PC 앱 알림을 띄웠습니다. 화면 오른쪽 아래에 알림이 보이면 정상입니다. (PC 앱은 켜져 있을 때만 알림이 옵니다)'
              }
            : { ok: false, text: '알림을 띄우지 못했습니다. 아래 "윈도우 알림 설정"을 확인해 주세요.' }
        )
        return
      }
      await ensureWebPushSubscription()
      const r = await sendTestPush()
      if (!r.ok) {
        setMsg({ ok: false, text: r.error ?? '시험 알림 요청에 실패했습니다.' })
        return
      }
      if (r.devices === 0) {
        setMsg({ ok: false, text: '이 계정에 등록된 기기가 없습니다. [알림 켜기]를 다시 눌러 주세요.' })
        return
      }
      setMsg({
        ok: true,
        text: `이 기기에 바로 1개, 서버를 거쳐 내 기기 ${r.devices}대 중 ${r.sent}대로 시험 알림을 보냈습니다. 몇 초 안에 "${BRAND_SHORT} 알림 테스트 🔔"가 오면 정상입니다.`
      })
    } finally {
      setBusy(null)
    }
  }

  const permLabel =
    perm === 'granted' ? '켜짐' : perm === 'denied' ? '차단됨' : perm === 'default' ? '아직 설정 안 함' : '지원 안 됨'
  const permTone =
    perm === 'granted' ? 'bg-emerald-50 text-emerald-700' : perm === 'denied' ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-700'
  const deviceLabel = electron ? 'PC 앱' : mobile ? (ios ? (isStandalone() ? '아이폰 앱(홈 화면)' : '아이폰 사파리') : '폰 브라우저/앱') : 'PC 브라우저'

  return (
    <div className="space-y-4">
      <Card title="알림 설정">
        <div className="flex flex-wrap items-center gap-2 text-[14.5px]">
          <span className="text-[#475569]">이 기기</span>
          <span className="rounded-full bg-[#f8fafc] px-2.5 py-0.5 text-[13.5px] font-bold text-[#1e293b]">{deviceLabel}</span>
          <span className="text-[#475569]">알림</span>
          <span className={['rounded-full px-2.5 py-0.5 text-[13.5px] font-bold', permTone].join(' ')}>{permLabel}</span>
        </div>

        {ios && !isStandalone() ? (
          <p className="mt-3 flex items-start gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[13.5px] text-amber-800">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            아이폰은 사파리 창에서는 알림을 받을 수 없습니다. 아래 &quot;아이폰&quot; 방법대로 홈 화면에 추가한 뒤, 그 아이콘으로 열어서 알림을 켜 주세요.
          </p>
        ) : null}
        {electron ? (
          <p className="mt-3 flex items-start gap-1.5 rounded-xl border border-[#cfe3ff] bg-[#e8f3ff] px-3 py-2 text-[13.5px] text-[#1957c2]">
            <Monitor className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            PC 앱은 켜져 있는 동안 알림이 뜹니다. 앱을 꺼 두어도 알림을 받으려면 크롬이나 엣지에서 {BRAND_SHORT} 사이트를 열고 거기서 알림을 켜 주세요.
          </p>
        ) : null}

        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void enable()}
            disabled={busy !== null}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#2272eb] px-4 py-2.5 text-[15px] font-bold text-white shadow-sm transition hover:brightness-110 disabled:opacity-60"
          >
            {busy === 'enable' ? <Loader2 className="h-4 w-4 animate-spin" /> : <BellRing className="h-4 w-4" />}
            알림 켜기
          </button>
          <button
            type="button"
            onClick={() => void test()}
            disabled={busy !== null}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#b3d4ff] bg-white px-4 py-2.5 text-[15px] font-bold text-[#1b64da] transition hover:bg-[#e8f3ff] disabled:opacity-60"
          >
            {busy === 'test' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            알림 테스트
          </button>
        </div>

        {msg ? (
          <p
            className={[
              'mt-3 flex items-start gap-1.5 rounded-xl px-3 py-2 text-[13.5px] font-medium',
              msg.ok ? 'border border-emerald-200 bg-emerald-50 text-emerald-800' : 'border border-rose-200 bg-rose-50 text-rose-700'
            ].join(' ')}
          >
            {msg.ok ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
            {msg.text}
          </p>
        ) : null}

        <p className="mt-3 text-[12.5px] text-[#64748b]">
          앱을 닫아도 오는 알림: 고객등록 새 요청 · 총무 메모 · 완료 · 반려. 그 밖의 알림(DB 배정, 면책 종료 등)은 앱이 켜져 있을 때 뜹니다.
        </p>
      </Card>

      <MapNavCard />

      <Card title="알림 표시 시간">
        <p className="mb-3 text-[13.5px] text-[#475569]">알림 창이 화면에 몇 초 동안 떠 있을지 고르세요. 이 기기에만 저장됩니다.</p>
        <div className="flex flex-wrap gap-2">
          {NOTIFY_SECONDS_OPTIONS.map((sec) => (
            <button
              key={sec}
              type="button"
              onClick={() => pickSeconds(sec)}
              className={[
                'rounded-xl px-4 py-2 text-[15px] font-bold transition',
                seconds === sec ? 'bg-[#2272eb] text-white shadow-sm' : 'border border-[#e2e8f0] bg-white text-[#334155] hover:border-[#b3d4ff]'
              ].join(' ')}
            >
              {notifySecondsLabel(sec)}
            </button>
          ))}
        </div>
        <p className="mt-3 text-[12.5px] text-[#64748b]">
          PC에 적용됩니다(사이트 안 알림 카드·화면 오른쪽 아래 알림). 폰은 직접 지울 때까지 알림이 계속 남습니다.
          바꾼 뒤 [알림 테스트]로 확인해 보세요.
        </p>
      </Card>

      <Card title="컴퓨터(PC) 알림 켜는 방법">
        <Guide
          title={`① 크롬·엣지에서 ${BRAND_SHORT} 사이트를 쓸 때 (앱을 닫아도 알림 받기)`}
          steps={[
            `크롬 또는 엣지로 ${BRAND_SHORT} 사이트에 로그인합니다.`,
            '이 화면의 [알림 켜기]를 누르고, 주소창 아래 뜨는 창에서 [허용]을 누릅니다.',
            '차단했었다면: 주소창 왼쪽 자물쇠(또는 설정) 아이콘 → 사이트 설정 → 알림 → [허용]으로 바꾸고 새로고침합니다.',
            '브라우저를 닫아도 받으려면: 크롬 설정 → 시스템 → "Google Chrome이 종료되어도 백그라운드 앱 계속 실행" 켜기 (엣지: 설정 → 시스템 및 성능 → "Microsoft Edge가 닫힌 후에도 백그라운드 확장 및 앱 계속 실행" 켜기).',
            '[알림 테스트]를 눌러 화면 오른쪽 아래에 알림이 뜨는지 확인합니다.'
          ]}
        />
        <Guide
          title={`② ${BRAND.name} PC 앱을 쓸 때`}
          steps={[
            'PC 앱은 켜져 있는 동안 알림이 뜹니다 (작업 표시줄에 최소화해 둬도 됩니다).',
            '[알림 테스트]를 눌러 화면 오른쪽 아래에 알림이 뜨는지 확인합니다.',
            '안 뜨면 아래 ③ 윈도우 알림 설정을 확인하고, 앱을 최신 버전으로 업데이트해 주세요.'
          ]}
        />
        <Guide
          title="③ 윈도우 알림 설정 (알림이 안 뜰 때)"
          steps={[
            '시작 → 설정 → 시스템 → 알림 으로 들어갑니다.',
            '맨 위 "알림"을 [켬]으로 둡니다.',
            `아래 앱 목록에서 Google Chrome / Microsoft Edge / ${BRAND.name} 를 [켬]으로 둡니다.`,
            '"방해 금지"(윈도우 10은 "집중 지원")가 켜져 있으면 끕니다.'
          ]}
        />
        <Guide
          title="맥(Mac)"
          steps={['시스템 설정 → 알림 → Google Chrome(또는 사용하는 브라우저) → 알림 허용을 켭니다.', '"집중 모드"가 켜져 있으면 끕니다.']}
        />
      </Card>

      <Card title="폰 알림 켜는 방법">
        <Guide
          title="안드로이드(갤럭시 등)"
          steps={[
            `크롬으로 ${BRAND_SHORT} 사이트에 로그인합니다 (홈 화면에 추가해 앱처럼 써도 됩니다).`,
            '[알림 켜기] → [허용]을 누릅니다.',
            '차단했었다면: 폰 설정 → 애플리케이션 → Chrome → 알림 → 허용, 그리고 크롬 주소창 자물쇠 → 권한 → 알림 허용.',
            '[알림 테스트]로 확인합니다.'
          ]}
        />
        <Guide
          title="아이폰"
          steps={[
            `사파리로 ${BRAND_SHORT} 사이트를 엽니다.`,
            '아래 가운데 [공유] 버튼 → [홈 화면에 추가]를 누릅니다.',
            `홈 화면에 생긴 ${BRAND_SHORT} 아이콘으로 앱을 열고 로그인합니다 (사파리 창에서는 알림이 안 옵니다).`,
            '[알림 켜기] → [허용] 후 [알림 테스트]로 확인합니다.',
            `안 오면: 아이폰 설정 → 알림 → ${BRAND_SHORT} → 알림 허용 켜기.`
          ]}
        />
      </Card>
    </div>
  )
}

/** 지도 버튼 고르기 — 체크한 지도만 일정·고객·DB 화면의 주소 옆에 보인다. */
function MapNavCard(): JSX.Element {
  const checked = useCheckedMapNavs()
  const names = MAP_NAVS.filter((m) => checked.includes(m.id)).map((m) => m.label)
  return (
    <Card title="지도 버튼">
      <p className="mb-3 text-[13.5px] text-[#475569]">주로 쓰는 지도를 체크하면 주소 옆에 그 지도만 보입니다. 이 기기에만 저장됩니다.</p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {MAP_NAVS.map((m) => {
          const on = checked.includes(m.id)
          return (
            <label
              key={m.id}
              className={[
                'flex min-h-[48px] cursor-pointer items-center gap-2.5 rounded-xl border px-3 text-[15px] font-bold transition',
                on ? 'border-[#2272eb] bg-[#e8f3ff] text-[#1b64da]' : 'border-[#e2e8f0] bg-white text-[#334155] hover:border-[#b3d4ff]'
              ].join(' ')}
            >
              <input type="checkbox" checked={on} onChange={() => toggleMapNav(m.id)} className="h-5 w-5 shrink-0 accent-[#2272eb]" />
              {m.label}
            </label>
          )
        })}
      </div>
      <p role="status" className="mt-3 text-[13px] text-[#475569]">
        {names.length ? `지금은 ${names.join('·')}만 보입니다.` : '체크한 지도가 없어 네 개가 모두 보입니다.'}
      </p>
    </Card>
  )
}

function Guide({ title, steps }: { title: string; steps: string[] }): JSX.Element {
  return (
    <div className="mb-3 last:mb-0">
      <div className="mb-1 text-[14.5px] font-bold text-[#1e293b]">{title}</div>
      <ol className="list-decimal space-y-0.5 pl-5 text-[13.5px] leading-5 text-[#475569]">
        {steps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
    </div>
  )
}
