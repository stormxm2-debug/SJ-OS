package com.sjinvest.otp

import android.content.Context

/** 공용 상수 + 인증번호 추출/중복 판정 + 진단 로그 (알림 리스너·접근성 리더 공용). */
object Otp {
    const val PREFS = "sj_otp"
    val KEYWORDS = listOf("인증", "OTP", "verification", "코드", "보안", "승인", "본인확인", "인증번호")
    // 더 구체적인 채널명을 앞에 둬야 firstOrNull 이 정확히 집는다 (삼성화재금융서비스 ⊃ 삼성화재).
    val INSURERS = listOf(
        "삼성화재금융서비스", "삼성화재", "현대해상", "DB손해보험", "KB손해보험", "메리츠", "흥국",
        "롯데손해보험", "한화손해보험", "NH농협손해보험", "NH농협", "MG손해보험", "하나손해보험",
        "AXA", "캐롯", "삼성생명", "한화생명", "교보생명", "라이나"
    )

    // 보안 알림톡(내용 숨김) 자동 열기용 — 금융/보험/인증 채널 판별 힌트.
    val FINANCE_HINTS = listOf(
        "보험", "화재", "생명", "손해", "손보", "은행", "저축", "카드", "캐피탈", "증권",
        "농협", "수협", "신협", "새마을", "우체국", "캐롯", "메리츠", "흥국", "롯데",
        "삼성화재", "현대해상", "DB", "KB", "한화", "AXA", "NH", "MG", "하나", "신한",
        "우리", "국민", "기업", "토스", "카카오뱅크", "케이뱅크", "제주은행", "NICE", "PASS",
        "알림톡", "인증"
    )

    /** 보안 알림톡을 자동으로 연 시각(접근성 리더가 읽은 뒤 뒤로가기 판단용). */
    @Volatile
    var autoOpenAt: Long = 0L

    // '인증번호' 류 키워드에 바로 붙은 숫자만 추출 (화면 전체의 날짜·전화번호·광고 숫자 오탐 방지).
    private val CODE_AFTER = Regex(
        "(?:인증\\s*번호|인증\\s*코드|인증\\s*확인\\s*번호|OTP|verification(?:\\s*code)?)\\D{0,8}(\\d{4,8})",
        RegexOption.IGNORE_CASE
    )
    // 숫자가 키워드 앞에 오는 포맷(예: DB손해보험 "[639742]휴대폰 SMS 인증번호") — 사이 간격을 넓게 허용.
    private val CODE_BEFORE = Regex(
        "(\\d{4,8})[^0-9\\n]{0,16}?인증\\s*(?:번호|코드)",
        RegexOption.IGNORE_CASE
    )

    /**
     * 인증번호 추출. '인증번호/인증코드/OTP' 키워드 바로 옆의 4~8자리만 집는다.
     * 후보가 여러 개면 6자리를 우선(대부분의 OTP가 6자리). 키워드에 붙은 숫자가 없으면 null.
     */
    fun extractCode(body: String): String? {
        val cands = (CODE_AFTER.findAll(body).map { it.groupValues[1] } +
            CODE_BEFORE.findAll(body).map { it.groupValues[1] }).toList()
        if (cands.isEmpty()) return null
        // 화면엔 과거 인증번호도 함께 보이므로 가장 최근(아래쪽) 것을 우선, 6자리 우선.
        val six = cands.filter { it.length == 6 }
        return if (six.isNotEmpty()) six.last() else cands.last()
    }

    private val recent = HashMap<String, Long>()

    /** 60초 내 동일 코드는 1회만 전송 (알림/화면 중복 방지, 두 경로 공용). */
    fun isDuplicate(code: String): Boolean {
        val now = System.currentTimeMillis()
        synchronized(recent) {
            recent.entries.removeAll { now - it.value > 60_000 }
            if (recent.containsKey(code)) return true
            recent[code] = now
            return false
        }
    }

    // ── 진단 로그 (앱 화면에 최근 감지 내역 표시) ──
    private const val LOG_MAX = 25

    fun log(ctx: Context, line: String) {
        val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val ts = android.text.format.DateFormat.format("MM-dd HH:mm:ss", System.currentTimeMillis())
        val prev = prefs.getString("log", "") ?: ""
        val combined = "$ts  $line\n$prev"
        val trimmed = combined.split("\n").filter { it.isNotBlank() }.take(LOG_MAX).joinToString("\n")
        prefs.edit().putString("log", trimmed).apply()
    }

    fun readLog(ctx: Context): String =
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("log", "") ?: ""

    fun clearLog(ctx: Context) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove("log").apply()
    }

    fun resultText(rc: Int): String = when {
        rc in 200..299 -> "전송성공($rc)"
        rc == -1 -> "전송오류(네트워크)"
        rc == -2 -> "URL/토큰 비어있음"
        else -> "전송실패($rc)"
    }
}
