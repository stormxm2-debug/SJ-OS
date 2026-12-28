# 외부에서 가져온 스킬

아래 스킬은 공개 저장소의 특정 커밋을 그대로 복사한 것이다. 자동으로 업데이트되지 않는다.
업데이트할 때는 원본의 변경 내용을 읽어 본 뒤 폴더를 통째로 바꾸고 커밋 값을 고친다.

| 스킬 폴더 | 부르는 말 | 원본 | 커밋 | 라이선스 |
|---|---|---|---|---|
| `grill-me`, `grilling` | `/grill-me` | mattpocock/skills | `a4351dd7ce7ab86cc94a183efb05abaccbae2470` | MIT |
| `web-design-guidelines` | `/web-design-guidelines` | vercel-labs/agent-skills | `18e8440f8e9eebe072fe1617bf19af957e942a97` | MIT (원본 README 표기) |
| `humanize-korean`, `humanize`, `humanize-scan`, `humanize-redo` + `agents/humanize-*.md` | `/humanize-scan`, `/humanize` | epoko77-ai/im-not-ai (v2.5.4) | `2b38e63cbb48ac23d2909bce6d8206e214f90b20` | MIT |
| `copywriting`, `cro` | `/copywriting`, `/cro` | coreyhaines31/marketingskills | `52e78c716af775e50b80f72025413872aa0b09b5` | MIT |

원본에서 뺀 것: 평가용 `evals/`, Codex 전용 `agents/openai.yaml`, im-not-ai의 유지보수용 에이전트.

`humanize`는 작업한 글을 `_workspace/`에 남긴다. 고객 정보가 올라가지 않도록 `.gitignore`에 넣어 두었다.
