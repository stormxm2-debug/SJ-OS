# KB 워커 자동 시작 (원클릭)

1. **처음 한 번만** `install-autostart.bat` 더블클릭 → 시작 폴더에 `SJ-OS-KB-Worker.lnk` 바로가기가 생기고, 물어보면 `Y`를 눌러 바로 시작합니다. 이제 PC를 켤 때마다 최소화된 창으로 자동 실행됩니다.
2. **확인**: 같은 폴더의 `worker.log`를 메모장으로 열면 `git pull`·`npm install`·`npm run build`·워커 로그가 시간순으로 쌓입니다. (`.env` 값은 절대 찍지 않고 `있음/없음`과 `DRY_RUN` 여부만 표시합니다.)
3. **끄기**: `Win+R` → `shell:startup` → `SJ-OS-KB-Worker.lnk` 삭제(다음 부팅부터 자동 시작 안 함). 지금 도는 워커는 최소화 창을 닫거나, `worker.stop` 파일을 만든 뒤 닫으면 다시 시작하지 않습니다(`worker.stop`은 지우면 시작 가능).

- 수동 실행: `start-kb-worker.bat` 더블클릭. 이미 실행 중이면 두 번 켜지 않고 바로 종료합니다.
- `start-kb-worker.bat` 순서: `git pull --ff-only origin main`(인터넷/충돌로 실패하면 경고만 남기고 기존 파일로 계속) → 필요할 때만 `npm install`·`npm run build` → `node dist\index.js --watch` → 종료되면 10초 뒤 자동 재시작(SJ-OS 연결 실패인 코드 3 포함). **설정 오류(코드 2)만 다시 켜지 않고 멈춥니다.**
- **설정 오류로 멈추면** 창 제목이 `SJ-OS KB Worker - 설정 오류로 멈춤` 으로 바뀌고, `[멈춘 이유]` 를 보여 준 채 키를 누를 때까지 창이 열려 있습니다. 자동 시작은 최소화 창이라 저절로 앞에 뜨지 않으니, **작업 표시줄에서 창을 눌러** 확인하세요. 고친 뒤 `start-kb-worker.bat` 을 다시 더블클릭하면 됩니다.
  - 이유는 `worker.log` 에서 이번 실행의 오류 줄(워커가 이미 민감값을 가린 줄)만 골라 보여 줍니다. `.env` 값은 보여 주지 않습니다.
  - 예: `kb-flow.json` 의 `"dryRunOnly": true` 와 `.env` 의 `DRY_RUN=false` 가 함께 있으면 멈춥니다.
- `worker.stop` 파일이 있으면 시작하지 않습니다(일시 정지 스위치).
