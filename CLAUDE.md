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

## UI 규칙 — 글자 대비 (반드시 지킬 것)

앱 셸은 **어두운 테마**(`bg-slate-950 text-slate-200`)라, 기본 글자색이 **밝은 회색**이다.
그래서 **흰색/밝은 배경** 위에 글자를 올리면, 색을 명시하지 않은 글자는 밝은 기본색을
물려받아 **흰 바탕에 흰 글씨처럼 안 보인다** (발신자 확인 카드에서 실제로 발생).

따라서 **흰색·밝은 배경의 카드/모달/오버레이/팝업**을 만들 때:
1. 컨테이너 최상단에 **진한 기본 글자색을 명시**한다 — 예: `bg-white text-slate-900`.
   (기본색 상속에 절대 의존하지 말 것.)
2. 제목은 `text-slate-900`, 본문/값은 `text-slate-800`~`text-slate-700`,
   보조 라벨은 `text-slate-600`(그 이하로 흐리게 쓰지 말 것). 강조는 `font-medium` 이상.
3. 반대로 **어두운 배경** 위 글자는 `text-white`/`text-slate-100`~`200`.
4. 비워질 수 있는 값은 폴백을 둔다 — 예: `{name || '이름 미상'}`.

새 화면을 만든 뒤에는 이 대비 규칙을 먼저 자가 점검한다 (대표가 매번 "안 보인다"고
지적하지 않도록).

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

## UI color rule (must follow)

`tailwind.config.js` remaps colors for the bright theme, so default Tailwind
names do NOT look like their names:
- `slate` is inverted: `slate-50…500` are DARK, `slate-700…950` are light.
- Accent families (sky, amber, emerald, violet, rose, indigo, cyan, orange,
  teal, blue, green, fuchsia): shades `100–400` are remapped to DARK vivid
  colors (they were text shades for the old dark theme).

Therefore, for any light background / pastel tile / badge, use **fixed hex
values** (e.g. `bg-[#e0f2fe] text-[#075985]`), never `bg-sky-100`,
`bg-slate-100`, etc. `*-50` and `*-500…900` are unchanged. After changing
colors, render the component with the built CSS and look at it before
reporting.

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
