# G2T (Gemini to Termux) 개발 인수인계서

## 1. 개요

G2T는 Gemini 앱과 Termux를 잇는 개인용 안드로이드 브릿지 앱이다. 사용자가 Gemini 앱에서 자연어로 요청하면, Gemini가 G2T의 AppFunctions를 호출하고, G2T가 Termux의 RUN_COMMAND 인텐트로 명령을 실행한다. 이를 통해 Gemini 앱 단독으로는 불가능한 작업(바이브 코딩, 원격 서버 제어 등)을 Termux 생태계로 확장한다.

- 정체성: Termux 전용 브릿지. 실제 실행 능력은 모두 Termux에서 나오며, G2T는 중계·권한·작업 관리만 담당한다.
- 배포: 개인 사용 목적. Gemini 앱 개발자 모드로 로컬 테스트하며, Connected Apps Platform 프리뷰 등록은 하지 않는다.
- G2T 내부에 별도 AI는 두지 않는다. 자연어 해석과 파라미터 생성은 Gemini가 담당한다.
- 패키지명: `org.parkjw.apps.g2t`

## 2. 전제 환경

| 항목 | 내용 |
|---|---|
| 기기 | 갤럭시 스마트폰 |
| Termux | 필수. `~/.termux/termux.properties`에 `allow-external-apps=true` 설정 |
| Termux:API | 필수(알림 기능의 기반, 6-2절 참조). Termux와 동일 출처(F-Droid 또는 GitHub)에서 설치해 서명 일치 필요 |
| Termux 내 도구 | Claude Code CLI(`claude -p`), ssh, Tailscale로 연결된 원격 머신 |
| 라이브러리 | Jetpack AppFunctions (알파) |
| Gemini | Gemini 앱 개발자 모드 활성화 |

## 3. 아키텍처

흐름: 사용자 발화 → Gemini 앱 → G2T AppFunction 호출 → G2T가 Termux RUN_COMMAND 인텐트 전송 → Termux에서 명령 실행 → 결과를 PendingIntent로 G2T가 수신 → 작업 저장소에 기록 → Termux:API로 완료 알림.

- G2T 매니페스트에 `com.termux.permission.RUN_COMMAND` 권한 선언 및 런타임 부여 필요.
- SSH, HTTP 호출 등도 모두 Termux에서 실행하므로 실행기는 Termux 하나로 통일한다.

## 4. 노출할 AppFunctions

| 함수 | 역할 |
|---|---|
| `listActions` | 등록된 액션 목록과 설명, 파라미터 반환 |
| `runAction(name, params)` | 사전 정의 액션 실행. 작업 ID를 즉시 반환 |
| `runCommand(command)` | Gemini가 생성한 셸 명령 직접 실행. 작업 ID 즉시 반환 |
| `getJobResult(jobId)` | 작업 상태(대기/실행 중/완료/실패)와 출력 반환. jobId 생략 시 최근 작업 |
| `listJobs` | 최근 작업 목록 반환 |
| `readJobFile(jobId, offset, lines)` | 결과 파일의 특정 구간 반환 (6-1절) |

## 5. 액션 시스템 (단축어 방식)

- 액션은 설정 파일(JSON 등)로 정의하며, 액션 추가 시 앱 재빌드가 필요 없어야 한다.
- 액션 정의 항목: 이름, 설명(Gemini가 선택 근거로 사용), 파라미터 스키마, 실행할 명령 템플릿, 작업 디렉터리, 타임아웃, (선택) summary.
- 예시 액션: Claude Code 작업 요청(`claude -p "{prompt}"`, 프로젝트 경로 지정), Tailscale 원격 머신 SSH 명령, HTTP 호출, 안드로이드 앱 빌드 및 설치.
- 파라미터는 명령 템플릿에 삽입 시 반드시 셸 이스케이프 처리한다.

## 6. 비동기 작업 처리

- Gemini가 함수 응답을 오래 기다리지 못하므로, 실행 요청은 즉시 작업 ID를 반환한다.
- Termux 측에서 백그라운드로 실행하고 stdout, stderr, 종료 코드를 G2T에 저장한다.
- 완료 시 termux-notification(또는 G2T 자체 알림)으로 사용자에게 알린다.
- 앱이 Gemini 대화에 먼저 말을 거는 공식 경로는 없으므로, 결과 확인은 사용자가 Gemini에게 물어 getJobResult를 호출하는 방식으로 한다.
- 긴 출력은 요약 가능하도록 앞뒤 일부만 반환하고, 전체 로그는 G2T 앱에서 열람한다.

### 6-1. 결과 반환 형식 (음성 응답 기준)

G2T의 결과는 Gemini가 음성으로 전달하는 것을 전제로 두 층으로 나눈다. G2T는 특정 CLI(Claude 등)에 의존하지 않으며, 요약은 G2T가 아닌 Gemini가 수행한다.

| 층 | 내용 | 용도 |
|---|---|---|
| 응답 페이로드 | 상태, 종료 코드, 소요 시간, 출력 마지막 N줄(기본 50줄, 길이 제한), 전체 결과 파일 경로 | Gemini가 읽고 2~3문장으로 요약해 음성 전달 |
| 전체 결과 파일 | 실행 명령, stdout, stderr, 메타데이터를 담은 마크다운 | 상세 확인. 다운로드 폴더(예: `Download/G2T/<jobId>.md`)에 저장 |

- getJobResult 응답에 Gemini용 지시 문구(예: "사용자에게 2~3문장으로 요약해 전달할 것")를 포함한다.
- 출력 원문 전체를 응답에 넣지 않는다. 100줄 이상 출력도 페이로드는 제한 길이 이내로 유지한다.
- 사용자가 상세 내용을 원하면 Gemini가 결과 파일의 특정 구간을 읽어오도록 `readJobFile(jobId, offset, lines)` 함수를 추가로 노출한다.
- 액션 정의에 선택 옵션 `summary`를 둔다. 지정 시 해당 명령(예: CLI 자체 요약 출력, tail, grep 등)의 결과를 요약 원천으로 사용하고, 미지정 시 기본 규칙(마지막 N줄)을 따른다.

### 6-2. 알림 기능 (기본 스펙, 필수)

알림은 G2T의 핵심 기능이다. 비동기 작업 결과 전달과 승인 처리가 모두 알림에 의존하므로, 알림 없이는 G2T를 정상 사용할 수 없다.

| 알림 유형 | 시점 | 내용 및 동작 |
|---|---|---|
| 작업 시작 | 작업 접수 직후 | 작업 ID, 액션명. 진행 중 상태 유지(ongoing) |
| 작업 완료 | 정상 종료 시 | 결과 요약(출력 앞부분). 탭하면 G2T 작업 상세로 이동 |
| 작업 실패 | 비정상 종료 또는 타임아웃 | 종료 코드, 오류 요약, 재실행 버튼 |
| 승인 요청 | 바이패스 OFF 상태의 실행 요청 | 실행될 명령 원문, 승인/거절 버튼 |
| 차단 경고 | 차단 목록 명령 감지 시 | 차단 사유, 강제 승인 버튼(선택) |

- 구현: Termux 측 스크립트는 termux-notification(Termux:API)으로 진행·완료 알림을 띄우고, 승인 요청처럼 G2T가 처리해야 하는 버튼 동작은 G2T 자체 알림(NotificationCompat + 액션 버튼)으로 구현한다.
- 알림 버튼 동작(승인, 거절, 재실행, 취소)은 앱을 열지 않고 BroadcastReceiver로 처리한다.
- 알림 채널을 유형별로 분리해 사용자가 개별 설정할 수 있게 한다.
- 앱 최초 실행 시 알림 권한(POST_NOTIFICATIONS)과 Termux:API 설치 여부를 점검하고, 미충족 시 안내한다.

## 7. 실행 모드와 안전장치

| 모드 | 동작 |
|---|---|
| 바이패스 ON | 요청 즉시 실행 |
| 바이패스 OFF | 알림의 승인/거절 버튼으로 확인 후 실행 |

- 바이패스 ON에서도 차단 목록(예: `rm -rf /`, 디스크 포맷류)에 걸리는 명령은 거부하거나 강제로 확인을 요구한다.
- 모든 실행 이력(시각, 요청 원문, 실제 명령, 결과)을 로그로 남긴다.

## 8. G2T 앱 화면

- 설정: 바이패스 토글, 차단 목록 편집, 기본 타임아웃.
- 액션 관리: 액션 목록 조회, 설정 파일 불러오기 및 편집.
- 작업 내역: 상태, 전체 출력 로그.

## 9. 개발 단계 제안

1. Termux RUN_COMMAND 연동 및 결과 수신 PoC
2. 작업 저장소와 비동기 처리, 완료 알림
3. AppFunctions 노출 및 Gemini 개발자 모드 연동 테스트
4. 액션 설정 파일 시스템
5. 바이패스 모드, 승인 알림, 차단 목록
6. 앱 UI 정리

## 10. 확인 필요 사항

- AppFunctions 라이브러리가 알파이므로 최신 공식 문서(developer.android.com/ai/appfunctions)와 샘플 기준으로 API를 확인한다.
- Gemini 앱 개발자 모드에서 서드파티 AppFunctions 호출이 가능한 조건(기기, OS 버전)을 확인한다.
- 함수 호출의 응답 대기 한도를 실측한다.
