import { atom, memberOf, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderElement, SessionAppendMessage } from 'claude-code'

import type { Decision, Inbox, Lit } from '../types'
import { addAsked, addTurn, agendaContextOf, answeredOf, commandLineOf, doneOf, lineOf, markDone, markItemDone, mentionedOf, parseDecisions, reopenItem, pendingOf, recommendOf, setTurnTitle, titleOf, turnsOf } from './inbox'

const PANE = 'agenda-inbox'
const TITLE = 'Agenda'
const USAGE = '/agenda [list | done D1 D2 ... | auto [on | off] | clear]'
const ORANGE = '#ff9f1c'
const BLUE = '#6cb6ff'
const GRAY = '#8a8a8a'
// 턴 강조 배경: 주황을 어둡게 한 색. 행마다 따로 칠해도 이어져 한 덩어리로 보이게.
const TINT = '#3a2a12'
// 사람이 직접 보낸 프롬프트의 출처만 턴으로 센다 (알림·예약 실행·다른 플러그인 제외).
const PERSON_KINDS = new Set(['composer', 'bridge', 'sdk'])
const SUMMARY_PROMPT =
  '다음은 개발자가 AI 코딩 도구에 보낸 요청입니다. 무엇을 요청했는지 한국어 명사구 제목 하나로 20자 이내로 요약하세요. 제목만 출력하세요.'

// 상태는 대화 기록에 함께 저장한다 (lasts: "transcript"): 세션을 이어받으면 돌아오고 /clear 하면 비워진다.
// 형태를 바꿀 때는 shape 태그도 바꾼다: 이전 버전이 저장한 값을 받지 않게.
const inbox = atom({ plugin: 'agenda-inbox', key: 'inbox' } as const, { turn: 0, items: [] } as Inbox, {
  shape: 'inbox-2',
})

// 이동한 대화 행을 감싸는 테두리를 행마다 따로 켠다 (memberOf 로 requestId 별 값).
// 대화와 함께 저장할 값이 아니라 lasts 없이 쓴다.
const lit = atom({ plugin: 'agenda-inbox', key: 'lit' } as const, 'off' as Lit)
const LIT_MS = 3000
const doneOpen = atom({ plugin: 'agenda-inbox', key: 'doneOpen' } as const, false)
// 오토 모드. 대화와 함께 저장한다: 세션을 이어받으면 그대로, 새 세션은 꺼진 채로 시작한다.
const auto = atom({ plugin: 'agenda-inbox', key: 'auto' } as const, false)
// 2026-12-07 실제 대화 27개(결정 49건)로 잰 판정 문구. 바꾸면 다시 재 본다.
const JUDGE_SYSTEM = [
  '당신은 분류기입니다. 개발자가 AI 코딩 도구에 보낸 메시지가, 앞서 AI 가 물은 결정 요청 각각에 답한 것인지 판정합니다.',
  '답(answered=true): 선택지를 고르거나, 추천대로 하라고 하거나, 하라/하지 말라고 정해 준 경우.',
  '답 아님(answered=false): 그 결정에 대해 질문하거나, 설명을 요구하거나, 고민 중이거나, 되묻거나, 예시로 든 경우, 목록을 붙여 넣기만 한 경우.',
  'JSON 한 줄만 출력하세요. 형식: {"D1": {"answered": true, "choice": "고른 것 짧게"}, ...}',
].join('\n')

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// 엔진이 한 메시지를 여러 행으로 나눠 그리면 저장 uuid 의 앞 네 묶음을 유지한 id 를 쓴다
// (prompt-rail hooks/index.tsx:154-157 의 실측 주석 기준). 그래서 앞 24자로 맞춘다.
const rowKey = (id: string) => (UUID.test(id) ? id.slice(0, 24) : id)

const textOf = (content: SessionAppendMessage['content']) =>
  typeof content === 'string'
    ? content
    : (content ?? []).flatMap(block => (block.type === 'text' ? [block.text] : [])).join('\n')

// 미결이 있으면 패널을 열고, 열 수 없으면 알림으로 대신 알린다.
// 사람이 요청하지 않은 패널 열기는 사이드바가 되는 전체 화면에서만 한다 (reference.md:211).
async function announce($: EngineInterface, isFullscreen: boolean) {
  const count = pendingOf(await read($, inbox)).length
  if (count === 0) return
  if (isFullscreen && (await $.ui.open({ id: PANE, title: TITLE })).isPlaced) return
  $.ui.toast(`미결 결정 ${count}건 · /agenda`)
}

// 결정 요청 표식 규칙. 모드가 시스템 프롬프트 끝에 직접 넣는다: 설치만 하면 CLAUDE.md 를 고치지 않아도 동작하게.
// 내용이 바뀌지 않으니 프롬프트 캐시를 깨지 않는다. 형식을 바꾸면 inbox.ts 의 파서도 같이 바꾼다.
const MARKER_RULE = {
  id: 'agenda-inbox:decision-marker',
  scope: 'session',
  text: [
    '# 결정 요청 표식 (agenda-inbox 모드)',
    '사용자의 결정이 필요하면 응답 맨 끝에 아래 형식으로 적는다. 이 형식으로 적은 항목만 사용자의 Agenda 탭에 모인다.',
    '',
    '## 결정 필요',
    '- [D<n>] **짧은 제목** 질문 한 줄 (선택지: A / B, 추천: A)',
    '',
    '- ID 는 이 대화 안에서 이어지는 번호(D1, D2, …)를 쓴다. 같은 결정을 다시 물을 때만 같은 ID 와 같은 제목을 다시 쓴다.',
    '- 짧은 제목은 15자 안팎의 명사구로 쓴다. 탭에는 이 제목만 보인다.',
    '- 결정이 필요 없으면 이 절을 쓰지 않는다. 형식을 예시로 보여 줄 때는 코드 블록 안에 쓴다(코드 블록 안은 모이지 않는다).',
  ].join('\n'),
} as const

// 턴 목록에 보일 제목을 Haiku 로 만든다. 실패하면 첫 줄을 그대로 보여 준다.
// 호출 비용은 세션 비용(/cost)에 합산된다.
async function summarize($: EngineInterface, uuid: string, text: string) {
  const reply = await $.model.complete({ model: 'haiku', maxTokens: 60, prompt: `${SUMMARY_PROMPT}\n\n${text.slice(0, 2000)}` })
  if (!reply.isAnswered) return
  const title = reply.text.trim().split('\n')[0]!.replace(/^["'“”]+|["'“”]+$/g, '').slice(0, 40)
  if (title) await update($, inbox, v => setTurnTitle(v, uuid, title), { lasts: 'transcript' })
}

// 오토 모드: 프롬프트에 ID 로 적힌 미결 결정만 Haiku 에 보여 주고, 답했다고 본 것을 완료한다.
// ID 가 없는 프롬프트는 부르지 않는다. 판정은 프롬프트 전체로 한다: 앞뒤 문장(예: '예를 들어')이 답인지를 가른다.
// 길이는 턴 요약처럼 2000자로 자른다: 긴 로그를 붙여 넣은 프롬프트가 통째로 가지 않게.
async function autoClose($: EngineInterface, text: string) {
  const asked = mentionedOf(text, pendingOf(await read($, inbox)))
  if (asked.length === 0) return
  const prompt = `결정 요청:\n${asked.map(d => `- [${d.id}] ${d.question}`).join('\n')}\n\n개발자 메시지:\n"""\n${text.slice(0, 2000)}\n"""`
  const reply = await $.model.complete({ model: 'haiku', system: JUDGE_SYSTEM, prompt })
  if (!reply.isAnswered) return
  const answered = answeredOf(reply.text, asked)
  if (answered.length === 0) return
  const after = await update($, inbox, v => answered.reduce(markItemDone, v), { lasts: 'transcript' })
  // 판정을 기다리는 사이 다시 물었거나 직접 닫은 결정은 빼고, 이번에 실제로 닫힌 것만 알린다.
  const closed = answered.filter(a => doneOf(after).some(d => d.id === a.id && d.uuid === a.uuid && d.question === a.question))
  if (closed.length > 0) $.ui.toast(`자동 완료: ${closed.map(d => d.id).join(', ')}`)
}

// 강조 중인 행을 감싼다. box: 주황 테두리 + ▼ here, head: 배경 + ▼ here, band: 배경만.
function highlighted($: EngineInterface, e: Parameters<EngineInterface['ui']['resolve']>[0], mode: Lit, row: RenderElement): RenderElement {
  if (mode === 'off') return row
  const { Box, Text } = $.ui.resolve(e)
  const here = (
    <Text color={ORANGE} bold>
      ▼ here
    </Text>
  )
  if (mode === 'box')
    return (
      <Box flexDirection="column" borderStyle="round" borderColor={ORANGE}>
        {here}
        {row}
      </Box>
    )
  // 대화 행을 감싸는 Box 에는 width 를 줄 수 없다: 엔진이 트리를 거부해 강조가 통째로 사라진다
  // ("engine node under a Box with prop width"). 그래서 접힌 도구 묶음 행은 글자 폭만큼만 칠해진다.
  return (
    <Box flexDirection="column" backgroundColor={TINT}>
      {mode === 'head' && here}
      {row}
    </Box>
  )
}

export const register: Register = on => {
  // 대화 행의 rowKey(도구 행은 tool_use id) → 그 행이 그려진 requestId. 모듈 변수라 다시 불러오면
  // 비지만, 그때는 저장된 uuid 로 바로 이동을 시도한다.
  const drawn = new Map<string, string>()
  // 대화 행의 rowKey → 그 행이 속한 턴 번호. 턴을 누르면 프롬프트와 응답 행을 함께 강조하는 데 쓴다.
  // 이 프로세스에서 추가된 행만 안다: 세션을 이어받은 직후의 옛 턴은 프롬프트 행만 강조된다.
  const turnOfRow = new Map<string, number>()
  // 지금 강조 중인 행들과, 강조를 끄는 타이머가 아직 유효한지 가리는 번호.
  // 다른 항목을 누르면 앞의 강조는 바로 끄고, 앞 타이머는 무시한다: 강조는 늘 마지막으로 누른 것 하나.
  let litTargets: string[] = []
  let litToken = 0
  // 마지막으로 그려진 응답이 알려 준 전체 화면 여부.
  let isFullscreen = false

  on('session.start', async ($, e, next) => {
    // 탭은 연 순서로 놓이는 것으로 보여(확인 필요) 다른 일보다 먼저 연다: Flightdeck 보다 앞에 오도록.
    // 사람이 요청하지 않은 열기라 터미널이 144열보다 좁으면 엔진이 자리를 잡지 않고 기다린다.
    void $.ui.open({ id: PANE, title: TITLE }).catch(() => undefined)
    await $.command.register({ name: 'agenda', description: `Agenda 탭 (미결 결정·턴 목록): ${USAGE}` })
    return next(e)
  })

  // 사람이 보낸 프롬프트마다 탭의 미결 목록을 붙인다: Claude 가 채팅만 보고 탭과 다른 상태를 말하지 않게.
  on('prompt.submit', async ($, e, next) => {
    if (e.isMeta || !PERSON_KINDS.has(e.origin.kind)) return next(e)
    const block = agendaContextOf(await read($, inbox))
    return next(block === undefined ? e : { ...e, context: [...(e.context ?? []), block] })
  })

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    return { sections: [...composed.sections, MARKER_RULE] }
  })

  on('session.append', { door: ['prompt', 'command', 'response'] }, async ($, e, next) => {
    const stored = await next(e)
    if (e.agentId !== undefined || stored.deny !== undefined) return stored
    if (e.door === 'prompt' || e.door === 'command') {
      // 스킬 본문처럼 엔진이 덧붙인 행(isMeta)과, 사용자 행이 아닌 로컬 명령 기록(system)은 세지 않는다.
      if (stored.message.type !== 'user' || stored.message.isMeta) return stored
      const text = textOf(stored.message.content).trim()
      // 슬래시 스킬 명령은 명령 줄을 그대로 턴 제목으로 쓴다: 이미 짧아서 요약하지 않는다.
      const command = commandLineOf(text)
      if (command !== undefined) {
        const v = await update($, inbox, v => addTurn(v, command, stored.uuid), { lasts: 'transcript' })
        turnOfRow.set(rowKey(stored.uuid), v.turn)
      } else if (e.door === 'prompt' && PERSON_KINDS.has(e.origin.kind) && text) {
        const v = await update($, inbox, v => addTurn(v, text, stored.uuid), { lasts: 'transcript' })
        turnOfRow.set(rowKey(stored.uuid), v.turn)
        void summarize($, stored.uuid, text).catch(() => undefined)
        if (await read($, auto)) void autoClose($, text).catch(() => undefined)
      }
    } else if (stored.message.type === 'assistant') {
      // 응답 행과 그 안의 도구 호출(도구 행은 tool_use id 로 그려진다)을 지금 턴에 묶는다.
      const turn = (await read($, inbox)).turn
      turnOfRow.set(rowKey(stored.uuid), turn)
      const content = stored.message.content
      if (Array.isArray(content))
        for (const block of content) if (block.type === 'tool_use' && typeof block.id === 'string') turnOfRow.set(block.id, turn)
      const asked = parseDecisions(textOf(stored.message.content))
      if (asked.length > 0) {
        await update($, inbox, v => addAsked(v, asked, stored.uuid), { lasts: 'transcript' })
        await announce($, isFullscreen)
      }
    }
    return stored
  })

  // 대화 행마다 자기 강조 값(memberOf)만 읽는다: 강조가 바뀌면 그 행만 다시 그려지게.
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.viewport?.isFullscreen !== undefined) isFullscreen = e.viewport.isFullscreen
    drawn.set(rowKey(e.requestId), e.requestId)
    return highlighted($, e, await read($, memberOf(lit, e)), await next(e))
  })

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    drawn.set(rowKey(e.requestId), e.requestId)
    return highlighted($, e, await read($, memberOf(lit, e)), await next(e))
  })

  // 묶여 그려진 도구 호출은 첫 호출의 id 로 찾는다.
  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    const first = e.props.calls.find(call => call.tool_use_id)?.tool_use_id
    if (first) drawn.set(first, e.requestId)
    return highlighted($, e, await read($, memberOf(lit, e)), await next(e))
  })

  on('ui.render', { component: 'UserMessage' }, async ($, e, next) => {
    drawn.set(rowKey(e.requestId), e.requestId)
    return highlighted($, e, await read($, memberOf(lit, e)), await next(e))
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const value = await read($, inbox)
    const pending = pendingOf(value)
    const done = doneOf(value)
    const isDoneOpen = await read($, doneOpen)
    const isAuto = await read($, auto)
    const askedTurns = new Set(pending.map(d => d.turn))
    const doneTurns = new Set(done.map(d => d.turn))
    const check = <Text color={GRAY}>✓</Text>
    const dot = <Text color={ORANGE}>●</Text>

    // 사람이 누른 버튼에서만 대화 위치를 옮길 수 있다 (엔진 규칙).
    // 이동한 뒤 그 행을 LIT_MS 동안 강조한다: 이미 화면에 보이는 행이라 스크롤이 없어도 어느 행인지 보이게.
    // turn 을 주면 그 턴의 프롬프트와 응답 행을 모두 배경으로 강조하고, 없으면 그 행 하나를 테두리로 강조한다.
    const jump = async (label: string, uuid: string, turn?: number) => {
      const first = rowKey(uuid)
      const target = drawn.get(first) ?? uuid
      const moved = await $.ui.scroll({ to: { requestId: target }, block: 'start' })
      if (moved.deny) return $.ui.toast(`${label}: 이동하지 못했습니다 (${moved.deny})`)
      const rest =
        turn === undefined ? [] : [...turnOfRow].filter(([key, n]) => n === turn && key !== first).map(([key]) => drawn.get(key) ?? key)
      const marks: [string, Lit][] = turn === undefined ? [[target, 'box']] : [[target, 'head'], ...rest.map((id): [string, Lit] => [id, 'band'])]
      for (const id of litTargets) await update($, memberOf(lit, { requestId: id }), () => 'off')
      litTargets = marks.map(([id]) => id)
      const token = ++litToken
      for (const [id, mode] of marks) await update($, memberOf(lit, { requestId: id }), () => mode)
      void $.clock.sleep(LIT_MS).then(async () => {
        if (token !== litToken) return
        for (const id of litTargets) await update($, memberOf(lit, { requestId: id }), () => 'off')
        litTargets = []
      }).catch(() => undefined)
    }

    // Flightdeck 처럼 가운데 머리글과 범례를 두고, 구역마다 둥근 테두리 카드로 나눈다.
    // 미결 결정 카드를 위에 고정하고, 그 아래 턴 카드는 최근 턴부터 보여 준다.
    // 테두리 2칸 + 안쪽 여백 2칸을 뺀 폭으로 줄을 자른다: wrap="truncate" maxLines={1} 는 폭이 정해져야 자른다.
    const W = e.props.bodyColumns
    const inner = Math.max(1, W - 4)
    // 목록 key 는 위치가 아니라 항목으로 만든다: 위 항목이 빠져도 아래 버튼을 같은 key 로 다시 찾게.
    const keyOf = (d: Decision) => `${d.id}:${d.uuid.slice(0, 8)}:${titleOf(d.question)}`
    const DONE_COLUMNS = 8
    const REOPEN_COLUMNS = 10
    const turns = [...turnsOf(value)].reverse()

    return (
      <Box flexDirection="column" width={W}>
        <Box justifyContent="center" marginTop={1}>
          <Text bold wrap="truncate" maxLines={1}>
            AGENDA<Text dimColor> · </Text>
            {pending.length > 0 ? <Text color={ORANGE}>{pending.length} PENDING</Text> : <Text color={BLUE}>CLEAR</Text>}
          </Text>
        </Box>
        <Box justifyContent="center" columnGap={2} marginBottom={1}>
          <Text>
            {dot}
            <Text dimColor> open decision</Text>
          </Text>
          <Text>
            {check}
            <Text dimColor> done</Text>
          </Text>
          <Button key="auto-toggle" label={isAuto ? 'auto on' : 'auto off'} onPress={() => update($, auto, v => !v, { lasts: 'transcript' })} />
        </Box>

        <Box flexDirection="column" borderStyle="round" borderColor={ORANGE} paddingX={1} width={W}>
          <Box justifyContent="space-between">
            <Text color={ORANGE} bold>
              Pending
            </Text>
            <Text dimColor>{pending.length} open</Text>
          </Box>
          {pending.length === 0 && <Text dimColor>없음</Text>}
          {pending.map(d => {
            const recommend = recommendOf(d.question)
            return (
              <Box key={`d-${keyOf(d)}`} flexDirection="column">
                <Box flexDirection="row">
                  <Box width={Math.max(1, inner - DONE_COLUMNS)}>
                    <Button key={`go-${keyOf(d)}`} plain onPress={() => jump(d.id, d.uuid)}>
                      <Text wrap="truncate" maxLines={1}>
                        {dot} <Text bold>{d.id}</Text> {titleOf(d.question)}
                      </Text>
                    </Button>
                  </Box>
                  <Button
                    key={`done-${keyOf(d)}`}
                    label="done"
                    onPress={() => update($, inbox, v => markItemDone(v, d), { lasts: 'transcript' })}
                  />
                </Box>
                <Text dimColor wrap="truncate" maxLines={1}>
                  {'  '}턴 {d.turn}
                  {recommend ? ` · 추천 ${recommend}` : ''}
                </Text>
              </Box>
            )
          })}
        </Box>

        <Box flexDirection="column" borderStyle="round" borderColor={GRAY} paddingX={1} marginTop={1} width={W}>
          <Button key="done-toggle" plain onPress={() => update($, doneOpen, v => !v)}>
            <Text color={GRAY} bold>
              {isDoneOpen ? '▾' : '▸'} Done {done.length}
            </Text>
          </Button>
          {isDoneOpen &&
            [...done].reverse().map(d => (
              <Box key={`dn-${keyOf(d)}`} flexDirection="row">
                <Box width={Math.max(1, inner - REOPEN_COLUMNS)}>
                  <Button key={`go-dn-${keyOf(d)}`} plain onPress={() => jump(d.id, d.uuid)}>
                    <Text dimColor wrap="truncate" maxLines={1}>
                      ✓ {d.id} {titleOf(d.question)} · 턴 {d.turn}
                    </Text>
                  </Button>
                </Box>
                <Button
                  key={`reopen-${keyOf(d)}`}
                  label="reopen"
                  onPress={() => update($, inbox, v => reopenItem(v, d), { lasts: 'transcript' })}
                />
              </Box>
            ))}
        </Box>

        <Box flexDirection="column" borderStyle="round" borderColor={BLUE} paddingX={1} marginTop={1} width={W}>
          <Box justifyContent="space-between">
            <Text color={BLUE} bold>
              Turns
            </Text>
            <Text dimColor>{turns.length}</Text>
          </Box>
          {turns.length === 0 && <Text dimColor>아직 없음</Text>}
          {turns.map(t => (
            <Box key={`tr-${t.n}`} width={inner}>
              <Button key={`t-${t.n}`} plain onPress={() => jump(`턴 ${t.n}`, t.uuid, t.n)}>
                <Text wrap="truncate" maxLines={1}>
                  {askedTurns.has(t.n) ? dot : doneTurns.has(t.n) ? check : ' '} <Text dimColor>{String(t.n).padStart(3)}</Text> {t.title ?? t.text}
                </Text>
              </Button>
            </Box>
          ))}
        </Box>
      </Box>
    )
  })

  on('command.run', { command: 'agenda' }, async ($, e) => {
    const [verb = '', ...rest] = e.args.trim().split(/[\s,]+/).filter(Boolean)
    const ids = rest.map(id => id.toUpperCase())

    if (verb === '') {
      await $.ui.open({ id: PANE, title: TITLE })
      return {}
    }
    if (verb === 'list') {
      const pending = pendingOf(await read($, inbox))
      return { text: pending.length === 0 ? '미결 결정이 없습니다.' : pending.map(d => lineOf(d)).join('\n') }
    }
    if (verb === 'done') {
      if (ids.length === 0) return { text: `완료할 ID 를 적어 주세요: ${USAGE}` }
      const pendingIds = pendingOf(await read($, inbox)).map(d => d.id)
      await update($, inbox, v => markDone(v, ids), { lasts: 'transcript' })
      const closed = ids.filter(id => pendingIds.includes(id))
      const missing = ids.filter(id => !pendingIds.includes(id))
      return {
        text: [closed.length > 0 && `완료: ${closed.join(', ')}`, missing.length > 0 && `미결 목록에 없음: ${missing.join(', ')}`]
          .filter(Boolean)
          .join('\n'),
      }
    }
    if (verb === 'auto') {
      const arg = rest[0]?.toLowerCase()
      if (arg !== undefined && arg !== 'on' && arg !== 'off') return { text: `on 이나 off 로 적어 주세요: ${USAGE}` }
      const isOn = await update($, auto, v => (arg === undefined ? !v : arg === 'on'), { lasts: 'transcript' })
      return { text: isOn ? '오토 모드를 켰습니다. 프롬프트에 ID 로 답한 결정(예: d1 추천대로)을 Haiku 가 판정해 완료합니다.' : '오토 모드를 껐습니다.' }
    }
    if (verb === 'clear') {
      await update($, inbox, v => ({ ...v, items: [] }), { lasts: 'transcript' })
      return { text: '결정 수신함을 비웠습니다.' }
    }
    return { text: `알 수 없는 명령입니다: ${USAGE}` }
  })
}
