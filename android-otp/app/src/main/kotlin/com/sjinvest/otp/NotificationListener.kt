package com.sjinvest.otp

import android.content.Context
import android.os.Bundle
import android.os.PowerManager
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import kotlin.concurrent.thread

/**
 * 알림 접근으로 인증번호를 캡처한다. (문자 읽기 권한 불필요)
 * 자기 앱·시스템 제외, 모든 알림에서 '인증번호 + 숫자'면 전송. 카톡 알림톡 포함.
 * 보안 알림톡(내용 숨김)은 본문에 숫자가 없으므로, 금융/보험 채널이면 그 카톡창을
 * 자동으로 열어(화면 깨우기) 접근성 리더가 읽게 한다. (설정에서 끌 수 있음)
 */
class NotificationListener : NotificationListenerService() {
    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val pkg = sbn.packageName ?: return
        if (pkg == applicationContext.packageName) return
        if (IGNORED_PREFIXES.any { pkg.startsWith(it) }) return

        val n = sbn.notification ?: return
        val ex = n.extras ?: Bundle()
        val parts = ArrayList<String>()
        fun add(cs: CharSequence?) {
            val s = cs?.toString()?.trim()
            if (!s.isNullOrBlank()) parts.add(s)
        }
        add(ex.getCharSequence("android.title"))
        add(ex.getCharSequence("android.text"))
        add(ex.getCharSequence("android.bigText"))
        add(ex.getCharSequence("android.subText"))
        add(ex.getCharSequence("android.summaryText"))
        add(ex.getCharSequence("android.infoText"))
        ex.getCharSequenceArray("android.textLines")?.forEach { add(it) }
        @Suppress("DEPRECATION")
        ex.getParcelableArray("android.messages")?.forEach { p ->
            (p as? Bundle)?.let { add(it.getCharSequence("text")) }
        }
        add(n.tickerText)

        val title = ex.getCharSequence("android.title")?.toString() ?: ""
        val body = parts.joinToString(" ").trim()
        val isKakao = pkg == "com.kakao.talk"
        val code = Otp.extractCode(body)

        // 보안 알림톡(내용 숨김)만 자동으로 연다: '메시지가 도착했습니다' 류 + 금융/보험 채널일 때.
        // (내용이 보이는 일반 단톡방은 열지 않음 — 방이 열린 채 남는 오작동 방지)
        if (isKakao && code == null) {
            when {
                autoOpenEnabled() && isSecureAlimtalk(title, body) -> maybeAutoOpen(sbn, title)
                // 금융 채널인데 조건 미충족 → 알림 원문을 남겨 진단(필요 시 조건 확장).
                Otp.FINANCE_HINTS.any { "$title $body".contains(it, true) } ->
                    Otp.log(this, "[자동열기X] ${title.take(16)} | ${body.take(22)}")
            }
            return
        }

        val hasKw = Otp.KEYWORDS.any { body.contains(it, ignoreCase = true) }
        if (!isKakao && !hasKw) return
        if (code == null) return

        if (Otp.isDuplicate(code)) return

        val insurer = Otp.INSURERS.firstOrNull { body.contains(it) }
            ?: if (isKakao) title.takeIf { it.isNotBlank() && it != "카카오톡" } else null
        val sender = if (isKakao) "카카오톡" else title.ifBlank { "문자" }
        val tag = if (isKakao) "카톡알림" else "문자알림"

        val prefs = getSharedPreferences(Otp.PREFS, Context.MODE_PRIVATE)
        val url = prefs.getString("url", "") ?: ""
        val token = prefs.getString("token", "") ?: ""
        if (url.isBlank() || token.isBlank()) { Otp.log(this, "[$tag] $code → 토큰 미저장"); return }

        thread {
            val rc = Sender.post(url, token, code, insurer, sender, body.take(200))
            Otp.log(applicationContext, "[$tag] $code → ${Otp.resultText(rc)}")
        }
    }

    private fun autoOpenEnabled(): Boolean =
        getSharedPreferences(Otp.PREFS, Context.MODE_PRIVATE).getBoolean("auto_open", true)

    /** 내용 숨긴 보안 알림톡인가: '메시지가 도착/알림톡' 마커 + 금융·보험 채널일 때만 true. */
    private fun isSecureAlimtalk(title: String, body: String): Boolean {
        val t = "$title $body"
        val hidden = body.contains("메시지가 도착") || t.contains("알림톡")
        if (!hidden) return false
        return Otp.FINANCE_HINTS.any { t.contains(it, ignoreCase = true) }
    }

    /** 금융 보안 알림톡 창을 자동으로 연다(화면 깨우고 알림의 contentIntent 실행). 30초 내 동일 채널 1회. */
    private fun maybeAutoOpen(sbn: StatusBarNotification, title: String) {
        val key = title.ifBlank { sbn.packageName?.toString() ?: "kakao" }
        val now = System.currentTimeMillis()
        synchronized(lastOpen) {
            lastOpen.entries.removeAll { now - it.value > 30_000 }
            if (lastOpen.containsKey(key)) return
            lastOpen[key] = now
        }
        val intent = sbn.notification?.contentIntent
        if (intent == null) { Otp.log(this, "[자동열기] intent없음: $key"); return }
        try {
            @Suppress("DEPRECATION")
            val wl = (getSystemService(Context.POWER_SERVICE) as PowerManager).newWakeLock(
                PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP or PowerManager.ON_AFTER_RELEASE,
                "sjotp:open"
            )
            wl.acquire(6000)
        } catch (_: Exception) {}
        Otp.autoOpenAt = now
        val overlay = android.provider.Settings.canDrawOverlays(this)
        try {
            intent.send()
            if (overlay) Otp.log(this, "[자동열기] $key 창 여는 중…")
            else Otp.log(this, "[자동열기] $key 시도 — ③'다른 앱 위에 표시' 꺼져 있으면 폰 사용 중엔 안 열릴 수 있음")
        } catch (e: Exception) {
            Otp.log(this, "[자동열기 실패] $key — 폰 잠금 해제 필요할 수 있음")
        }
    }

    companion object {
        private val lastOpen = HashMap<String, Long>()
        private val IGNORED_PREFIXES = listOf(
            "com.android.systemui",
            "com.google.android.gms",
            "com.samsung.android.app.aodservice",
            "com.sec.android.app.launcher",
            "com.android.settings"
        )
    }
}
