package com.sjinvest.otp

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.telephony.TelephonyManager

/**
 * 전화 발신자 확인 — 전화가 울리면(RINGING) 걸려온 번호를 읽어 SJ 앱을
 * `?caller=<번호>`로 열어, 저장 안 한 번호라도 내 고객/내 DB면 누군지 바로 보여준다.
 *
 * targetSdk 28 + '다른 앱 위에 표시' 권한으로 백그라운드에서도 앱을 열 수 있다(OTP 자동열기와 동일).
 * 번호 추출은 READ_PHONE_STATE(기기에 따라 READ_CALL_LOG)로 EXTRA_INCOMING_NUMBER를 사용한다.
 */
class CallReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent?) {
        if (intent == null || intent.action != TelephonyManager.ACTION_PHONE_STATE_CHANGED) return
        val state = intent.getStringExtra(TelephonyManager.EXTRA_STATE) ?: return
        if (state != TelephonyManager.EXTRA_STATE_RINGING) return

        val number = intent.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER)?.trim()
        if (number.isNullOrBlank()) {
            Otp.log(ctx, "[발신] 번호 없음 — 전화 권한(④)을 확인하세요")
            return
        }

        val prefs = ctx.getSharedPreferences(Otp.PREFS, Context.MODE_PRIVATE)
        if (!prefs.getBoolean("caller_id", true)) return

        // 같은 수신이 PHONE_STATE로 여러 번 와도 3초 내 같은 번호는 한 번만 연다.
        val now = System.currentTimeMillis()
        val lastNum = prefs.getString("caller_last_num", "") ?: ""
        val lastAt = prefs.getLong("caller_last_at", 0L)
        if (number == lastNum && now - lastAt < 3000L) return
        prefs.edit().putString("caller_last_num", number).putLong("caller_last_at", now).apply()

        val base = (prefs.getString("app_url", "") ?: "").ifBlank { ctx.getString(R.string.default_app_url) }
            .trimEnd('/')
        val url = "$base/?caller=" + Uri.encode(number)
        try {
            val view = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            ctx.startActivity(view)
            Otp.log(ctx, "[발신] $number → SJ 앱 발신자 확인 열기")
        } catch (e: Exception) {
            Otp.log(ctx, "[발신] $number → 앱 열기 실패(${e.message ?: "오류"})")
        }
    }
}
