// uuid: 결정이 적힌 응답 행의 저장 id. 대화 위치로 이동할 때 쓴다.
// isDone: done 버튼이나 /inbox done 으로 완료한 결정. 접힌 Done 목록에 보인다.
export type Decision = { id: string; question: string; turn: number; uuid: string; isDone?: boolean }
// 사용자 프롬프트 한 번. text 는 첫 줄, title 은 Haiku 가 만든 요약 제목(오기 전에는 없음),
// uuid 는 프롬프트 행의 저장 id.
export type Turn = { n: number; text: string; title?: string; uuid: string }
// turn: 이 세션에서 지금까지 받은 사용자 프롬프트 수.
// items: 미결 항목과 최근 완료 항목.
// turns: 최근 턴 목록. 이 필드가 생기기 전에 저장된 값에는 없다.
export type Inbox = { turn: number; items: Decision[]; turns?: Turn[] }

// 행 강조 방식. box: 결정 응답 한 행을 테두리로, head·band: 턴 전체를 옅은 배경으로(head 는 맨 위 행, ▼ here 표시).
export type Lit = 'off' | 'box' | 'head' | 'band'

declare module 'claude-code' {
  interface PluginState {
    // lit: 패널에서 눌러 이동한 대화 행을 잠시 강조하는지. 행(requestId)마다 따로 둔다.
    // doneOpen: Done 목록을 펼쳤는지. 평소에는 접혀 있다.
    // auto: 오토 모드. 켜면 프롬프트에서 ID 로 답한 결정을 Haiku 판정으로 자동 완료한다.
    'agenda-inbox': { inbox: Shaped<Inbox>; lit: StateFamily<Lit>; doneOpen: boolean; auto: boolean }
  }
}
