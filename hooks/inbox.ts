import type { Decision, Inbox, Turn } from '../types'

// 엔진 API 를 쓰지 않는 순수 함수만 둔다. 엔진 API 는 register.tsx 에만 있다.

export type Asked = { id: string; question: string }

const FENCE = /^\s*(```|~~~)/
const SECTION = /^#{1,6}\s+결정 필요\s*$/
const HEADING = /^#{1,6}\s/
const ITEM = /^\s*[-*]\s*\[(D\d+)\]\s*(.+?)\s*$/i
const BOLD_TITLE = /^\*\*(.+?)\*\*/
const OPTIONS = /\s*\((?:선택지|options?)\s*:.*\)\s*$/i
// 추천은 선택지 기호 하나만 보여 준다 ('추천: A, 이유…' → 'A').
const RECOMMEND = /추천\s*:\s*([^\s,)]+)/
const KEPT_TURNS = 100
const KEPT_DONE = 30

// '## 결정 필요' 제목 아래, 다음 제목 전까지의 '- [Dn] 질문' 줄만 뽑는다.
// 표식이 없는 응답, 코드 블록 안의 예시에서는 아무것도 뽑지 않는다 (추측 추출 금지).
export function parseDecisions(text: string): Asked[] {
  const found: Asked[] = []
  let isInSection = false
  let isInFence = false
  for (const line of text.split('\n')) {
    if (FENCE.test(line)) {
      isInFence = !isInFence
      continue
    }
    if (isInFence) continue
    const trimmed = line.trim()
    if (SECTION.test(trimmed)) {
      isInSection = true
      continue
    }
    if (HEADING.test(trimmed)) {
      isInSection = false
      continue
    }
    const match = isInSection ? ITEM.exec(line) : null
    if (match) found.push({ id: match[1]!.toUpperCase(), question: match[2]! })
  }
  return found
}

// 표식 규칙의 '**짧은 제목**'. 없으면 선택지 괄호를 뺀 질문을 제목으로 쓴다.
export const titleOf = (question: string) =>
  BOLD_TITLE.exec(question)?.[1]?.trim() ?? question.replace(OPTIONS, '').trim()

// 문장 끝 마침표("추천: Slack. 이유…")는 추천값에 넣지 않는다.
export const recommendOf = (question: string) => RECOMMEND.exec(question)?.[1]?.trim().replace(/[.。]+$/, '')

// ID 와 제목이 모두 같으면 같은 결정을 다시 묻는 것으로 보고 최신 값으로 바꾼다.
// ID 가 같아도 제목이 다르면 다른 결정으로 보고 따로 남긴다: 미결 결정이 말없이 덮이지 않게.
// 완료한 결정을 같은 ID·같은 제목으로 다시 물으면 다시 미결로 돌린다.
export function addAsked(inbox: Inbox, asked: Asked[], uuid: string): Inbox {
  const items = [...allOf(inbox)]
  for (const one of asked) {
    const next: Decision = { id: one.id, question: one.question, turn: inbox.turn, uuid }
    const at = items.findIndex(d => d.id === one.id && titleOf(d.question) === titleOf(one.question))
    if (at === -1) items.push(next)
    else items[at] = next
  }
  return { ...inbox, items }
}

// 같은 ID 가 여럿이면 모두 완료한다.
export function markDone(inbox: Inbox, ids: string[]): Inbox {
  return keepRecentDone({ ...inbox, items: allOf(inbox).map(d => (ids.includes(d.id) ? { ...d, isDone: true } : d)) })
}

// 패널의 done 버튼: 같은 ID 의 다른 결정은 건드리지 않고 그 항목 하나만 완료한다.
export function markItemDone(inbox: Inbox, target: Decision): Inbox {
  const isTarget = (d: Decision) => d.id === target.id && d.uuid === target.uuid && d.question === target.question
  return keepRecentDone({ ...inbox, items: allOf(inbox).map(d => (isTarget(d) ? { ...d, isDone: true } : d)) })
}

// Done 목록의 reopen 버튼: 잘못 닫힌 결정(오토 모드 오판 등) 하나를 미결로 되돌린다.
export function reopenItem(inbox: Inbox, target: Decision): Inbox {
  const isTarget = (d: Decision) => d.id === target.id && d.uuid === target.uuid && d.question === target.question
  return { ...inbox, items: allOf(inbox).map(d => (isTarget(d) ? { ...d, isDone: false } : d)) }
}

// 완료 항목은 최근 KEPT_DONE 개만 남긴다: 대화 기록에 저장되는 값이 계속 커지지 않게.
function keepRecentDone(inbox: Inbox): Inbox {
  const done = allOf(inbox).filter(d => d.isDone)
  const dropped = new Set(done.slice(0, Math.max(0, done.length - KEPT_DONE)))
  return { ...inbox, items: allOf(inbox).filter(d => !dropped.has(d)) }
}

const COMMAND_NAME = /<command-name>([^<]*)<\/command-name>/
const COMMAND_ARGS = /<command-args>([^<]*)<\/command-args>/

// 슬래시 스킬 명령의 기록 행('<command-name>/mr</command-name>…')이면 '/mr app --create' 같은 명령 줄을 돌려준다.
export function commandLineOf(text: string): string | undefined {
  const name = COMMAND_NAME.exec(text)?.[1]?.trim()
  if (!name) return undefined
  const args = COMMAND_ARGS.exec(text)?.[1]?.trim()
  return args ? `${name} ${args}` : name
}

// 사용자 프롬프트에 'd3'·'D3' 처럼 적힌 ID 중 미결인 결정. 같은 ID 가 여럿이면 가장 최근 것 하나.
const MENTION = /(?<![A-Za-z0-9])[dD](\d+)(?!\d)/g
export function mentionedOf(text: string, pending: Decision[]): Decision[] {
  const ids = new Set([...text.matchAll(MENTION)].map(m => `D${m[1]}`))
  return [...ids].flatMap(id => pending.filter(d => d.id === id).slice(-1))
}

// Haiku 판정 응답('{"D1": {"answered": true, ...}}')에서 답했다고 본 결정만 고른다. 읽지 못하면 아무것도 고르지 않는다.
export function answeredOf(reply: string, asked: Decision[]): Decision[] {
  try {
    const verdict = JSON.parse(reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1)) as Record<string, { answered?: unknown }>
    return asked.filter(d => verdict[d.id]?.answered === true)
  } catch {
    return []
  }
}

export function addTurn(inbox: Inbox, text: string, uuid: string): Inbox {
  const n = inbox.turn + 1
  const firstLine = text.trim().split('\n')[0]!.slice(0, 200)
  return { ...inbox, turn: n, turns: [...turnsOf(inbox), { n, text: firstLine, uuid }].slice(-KEPT_TURNS) }
}

export function setTurnTitle(inbox: Inbox, uuid: string, title: string): Inbox {
  return { ...inbox, turns: turnsOf(inbox).map(t => (t.uuid === uuid ? { ...t, title } : t)) }
}

// 대화 기록에서 돌아온 값은 손상됐을 수 있으니 형태를 확인하고 읽는다.
const allOf = (inbox: Inbox): Decision[] => (Array.isArray(inbox?.items) ? inbox.items : [])
export const pendingOf = (inbox: Inbox) => allOf(inbox).filter(d => !d.isDone)
export const doneOf = (inbox: Inbox) => allOf(inbox).filter(d => d.isDone)
export const turnsOf = (inbox: Inbox): Turn[] => (Array.isArray(inbox?.turns) ? inbox.turns : [])

// 프롬프트에 붙여 Claude 에게 보낼 탭 상태. done·reopen·자동 완료는 탭에서만 일어나 채팅에 남지 않기 때문이다.
// 결정이 하나도 없으면 붙이지 않고, 다 닫혔으면 '없음' 을 알린다.
export function agendaContextOf(inbox: Inbox): string | undefined {
  if (allOf(inbox).length === 0) return undefined
  const pending = pendingOf(inbox)
  return [
    // '언급하지 말라' 는 지시를 일부러 넣지 않는다. 2026-12-07 평범한 프롬프트 6종 × 2회로 쟀을 때 코딩 질문에서는 언급하지 않았고,
    // '오늘 할 일 정리' 같은 요청에서는 미결 결정을 같이 짚었다. 사용자가 이쪽을 골랐다.
    '사용자의 Agenda 탭에 지금 미결로 남은 결정입니다. 사용자가 탭에서 직접 완료하거나 다시 연 것까지 반영된 목록이라, 대화 내용으로 짐작한 상태보다 이 목록이 맞습니다.',
    ...(pending.length > 0 ? pending.map(d => `- ${lineOf(d)}`) : ['- 없음']),
  ].join('\n')
}

export const lineOf = (d: Decision) => {
  const recommend = recommendOf(d.question)
  return `${d.id} ${titleOf(d.question)} (턴 ${d.turn}${recommend ? `, 추천 ${recommend}` : ''})`
}
