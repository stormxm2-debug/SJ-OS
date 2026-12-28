# CLAUDE.md — Project Instructions for Claude Code

Instructions for Claude Code (the **Lead Developer**) working in this repository.
See [`CTO_MANIFESTO.md`](./CTO_MANIFESTO.md) for the full governance charter.

## Roles

- **CEO:** the user — sets direction and approves outcomes.
- **CTO:** ChatGPT — owns architecture and technical review.
- **Lead Developer:** Claude Code — implements and ships in this repo.

## Product

- **SJ OS / SJ AI Company** — an AI company operating system for SJ Invest.
- **Goal:** build an AI company operating system that can develop insurance
  software.

## Rules (non-negotiable)

1. **Stability first** — safe, incremental changes.
2. **No unnecessary redesign** — do not rewrite working systems.
3. **Use the existing architecture** — reuse current modules and contracts;
   inspect before changing.
4. **Always typecheck and build before commit** — `npm run typecheck` and
   `npm run build` must pass.
5. **Meaningful commits** — clear, scoped messages.
6. **Continue from the backlog and current project state** — do not reset work.

## Tech stack

- **Electron** — desktop runtime (Node backend in the main process).
- **React + TypeScript** — renderer UI (the CEO command center).
- **Tailwind CSS** — styling.
- **electron-vite** — build/dev tooling.

## Project structure

```
src/
  main/        Electron main process (Node backend, coding engine, startup)
  preload/     Secure, typed IPC bridge (contextIsolation on)
  renderer/    React UI: pages, components, services, backlog, chief-of-staff
  shared/      Kernel, company services, providers, contracts, and types
docs/          Product & architecture documentation
```

Key areas:
- `src/shared/kernel/` — the company kernel (workers, meetings, scheduler, bus).
- `src/shared/company/` — company repository, state, and domain services.
- `src/shared/providers/` — worker providers (Claude, mock, provider-backed).
- `src/renderer/src/services/jarvis/` — Jarvis command/intent layer.
- `src/renderer/src/backlog/` — backlog store and autonomous loop.

## UI 색상·글자 대비 규칙 (반드시 지킬 것)

**이 앱은 밝은 테마**다(밝은 배경 + 진한 글자). 단, `tailwind.config.js`가 색 이름을
바꿔 쓰기 때문에 **Tailwind 기본 색 이름이 이름대로 보이지 않는다.** 이걸 모르고
`slate-900`(흰색)을 진한 글자로, `sky-100`(진한 파랑)을 연한 배경으로 써서 "안 보인다"는
지적이 반복됐다.

### 실제 색 (tailwind.config.js 기준)
| 토큰 | 실제 색 | 쓰임 |
|---|---|---|
| `slate-50`~`300` | 거의 검정~진회색 (`#0b1120`~`#334155`) | **진한 글자** (`text-slate-100/200`) |
| `slate-500` | 중간 회색 `#64748b` | 보조 글자 (이보다 흐리게 쓰지 말 것) |
| `slate-600`~`700` | 연회색 `#94a3b8`/`#cbd5e1` | 비활성·구분선 (글자로 쓰지 말 것) |
| `slate-800` | `#e2e8f0` | 테두리 |
| `slate-900` | **흰색** `#ffffff` | 카드 배경 (**글자색으로 쓰면 안 보임**) |
| `slate-950` | `#f5f8fd` | 앱 배경 |
| 강조색(sky·amber·emerald·violet·rose·indigo·cyan·orange·teal·blue·green·fuchsia) `100`~`400` | **진한 원색** | 글자색으로만 (배경으로 쓰면 진하게 나옴) |
| 강조색 `50`, `500`~`900` | 원래 Tailwind 색 | 그대로 |

### 규칙
1. **새로 만드는 화면은 고정 색코드(hex)를 쓴다.** 연한 배경·칩·배지는 특히 그렇다.
   - 제목/값: `text-[#0e1e3a]` · 본문: `text-[#334155]` · 보조 라벨: `text-[#475569]`~`text-[#64748b]`
   - 카드: `bg-white` · 연회색 칸: `bg-[#f1f5f9]` · 테두리: `border-[#e2e8f0]`
   - 연한 색 칸 예: 하늘 `bg-[#e0f2fe] text-[#075985]`, 노랑 `bg-[#fef3c7] text-[#92400e]`,
     초록 `bg-[#d1fae5] text-[#065f46]`, 보라 `bg-[#ede9fe] text-[#5b21b6]`, 빨강 `bg-[#ffe4e6] text-[#be123c]`
   - 진한 배경(남색 `#0e1e3a` 등) 위 글자는 `text-white` 또는 금색 `text-[#e6c877]`
2. **`bg-sky-100`·`bg-slate-100` 같은 연한 배경 토큰, `text-slate-900`·`text-slate-600` 같은 글자 토큰을 쓰지 않는다.**
   (기존 화면의 `text-slate-100/200`·`bg-slate-950/900`은 위 표대로 동작하므로 그대로 둬도 된다.)
3. **흰 카드·모달·오버레이·팝업은 컨테이너에 진한 글자색을 명시한다** — 예: `bg-white text-[#0e1e3a]`.
   기본 글자색 상속에 기대지 않는다.
4. 비어 있을 수 있는 값은 폴백을 둔다 — 예: `{name || '이름 미상'}`.
5. **색을 바꾼 뒤에는 빌드된 CSS(`out/renderer/assets/index-*.css`)로 실제로 렌더링해 보고 확인한 다음 보고한다.**

## 스킬은 Claude가 알아서 고른다

사용자가 스킬 이름이나 `/명령`을 외우지 않아도 되게 한다. 평소 말로 부탁하면 Claude가 아래 표에서 맞는 스킬을 골라 쓴다.

| 이런 부탁이면 | 쓸 스킬 |
|---|---|
| 무엇을 만들지 아직 흐릿함, 큰 기능을 새로 시작함 | `grilling` (먼저 "질문으로 정리하고 시작할까요?"라고 묻는다) |
| 새 페이지 만들기 | `hallmark` |
| 있는 화면을 예쁘게 다듬기 | `unslop` |
| 화면의 접근성·사용성 점검 | `web-design-guidelines` |
| 광고·홍보·페이지 문구 쓰기 | `copywriting` |
| 문의·신청이 적은 이유 찾기, 페이지 개선 | `cro` |
| 글이 AI 같은지 확인 | `humanize-scan` |
| 글을 사람이 쓴 것처럼 고치기 | `humanize-korean` |

1. 스킬을 썼으면 답변에 쉬운 말로 한 줄 알린다 — 예: "광고 문구 스킬로 썼습니다."
2. "뭐 할 수 있어?", "그 스킬 이름이 뭐였지?"라고 물으면 위 표를 쉬운 말과 예시 문장으로 보여 준다.
3. 표에 맞지 않는 일이나 간단한 수정에는 스킬을 억지로 쓰지 않는다.
4. `humanize-korean`은 사용량이 많이 드니 글을 고쳐 달라고 할 때만 쓴다. **약관 원문과 심의받은 광고 문구에는 쓰지 않는다**(표현이 바뀐다).
5. 화면 색은 어느 스킬을 쓰든 "UI 색상·글자 대비 규칙"이 먼저다.

출처와 커밋은 `.claude/THIRD_PARTY_SKILLS.md`와 아래 "디자인 스킬" 절에 있다.

## 디자인 스킬 (Hallmark · Unslop)

`.claude/skills/`에 들어 있어 이 저장소를 여는 모든 Claude Code 세션에서 바로 쓸 수 있다.

| 스킬 | 쓰는 때 | 부르는 법 | 출처 (고정 커밋) | 라이선스 |
|---|---|---|---|---|
| Hallmark | 새 페이지 만들기 | `/hallmark <만들 것>` · 점검만 `/hallmark audit <경로>` | [nutlope/hallmark](https://github.com/nutlope/hallmark) `04977e1` | MIT |
| Unslop | 이미 있는 화면 다듬기 | `/unslop <화면>` | [heydamir/unslop](https://github.com/heydamir/unslop) `86c7e48` | CC BY 4.0 (Damir Sokolovsky) |

1. **위의 "UI 색상·글자 대비 규칙"이 두 스킬의 색 규칙보다 먼저다.** 부딪히면 위 규칙을 따른다
   (예: Hallmark 점검은 고정 hex(48번)와 순백 `#fff`(7a번)를 FAIL로 잡지만, 여기서는 둘 다 정상이다).
2. 스킬 파일은 원본 그대로 둔다. 업데이트할 때는 출처에서 폴더째 다시 받아 바꾸고 위 표의 커밋을 고친다.
3. Unslop의 제작자 표시와 `LICENSE`는 지우지 않는다(라이선스 조건).

## Commands

```bash
npm install        # install dependencies
npm run dev        # launch the app in development (HMR)
npm run typecheck  # type-check node + web projects
npm run build      # type-check + build main, preload, renderer
npm run start      # preview a production build
```

## Definition of done (every change)

1. Change is scoped and reuses existing architecture.
2. `npm run typecheck` passes.
3. `npm run build` passes.
4. Commit with a meaningful message.

## Stop conditions

Stop and defer to the CEO/CTO when: a login/credential is required, a GitHub
push fails, a destructive command would be needed, or build/typecheck fails and
cannot be fixed safely.
