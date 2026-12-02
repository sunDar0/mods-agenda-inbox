import { expect, test } from 'claude-code/testing'

import { addAsked, commandLineOf, doneOf, markDone, parseDecisions, pendingOf, recommendOf, titleOf } from './inbox'

const REPLY = ['작업 보고입니다.', '', '## 결정 필요', '- [D1] 위치는? (선택지: A / B, 추천: A)', '- [d2] 탭을 넣을까요?', '', '## 다음', '- [D3] 제목 밖이라 무시'].join('\n')

test('표식 아래 항목만 뽑는다', async () => {
  expect(parseDecisions(REPLY)).toEqual([
    { id: 'D1', question: '위치는? (선택지: A / B, 추천: A)' },
    { id: 'D2', question: '탭을 넣을까요?' },
  ])
})

test('추천은 선택지 기호만 뽑는다', async () => {
  expect(recommendOf('**순서** 어떻게? (선택지: A / B, 추천: A 먼저 시험하고 안 되면 B)')).toBe('A')
  expect(recommendOf('**플랫폼** 어디로? (선택지: Slack / 기타, 추천: Slack. 커넥터가 있어요)')).toBe('Slack')
})

test('슬래시 스킬 명령 기록에서 명령 줄을 뽑는다', async () => {
  const record = '<command-message>mr</command-message>\n<command-name>/mr</command-name>\n<command-args>app --create</command-args>'
  expect(commandLineOf(record)).toBe('/mr app --create')
  expect(commandLineOf('<command-name>/clear</command-name>\n<command-args></command-args>')).toBe('/clear')
  expect(commandLineOf('그냥 프롬프트')).toBeUndefined()
})

test('표식이 없으면 아무것도 뽑지 않는다', async () => {
  expect(parseDecisions('- [D1] 제목 없이 쓴 항목')).toEqual([])
})

test('코드 블록 안의 예시는 뽑지 않는다', async () => {
  const text = ['예시입니다.', '```', '## 결정 필요', '- [D1] 예시 질문', '```', '## 결정 필요', '- [D2] 진짜 질문'].join('\n')
  expect(parseDecisions(text)).toEqual([{ id: 'D2', question: '진짜 질문' }])
})

test('같은 ID·같은 제목은 최신으로 바뀌고, 제목이 다르면 따로 남는다', async () => {
  const first = addAsked({ turn: 1, items: [] }, [{ id: 'D1', question: '**배포 시점** 언제 할까요? (선택지: A / B)' }], 'a1')
  const same = addAsked({ ...first, turn: 4 }, [{ id: 'D1', question: '**배포 시점** 다시 묻습니다' }], 'a4')
  expect(same.items).toEqual([{ id: 'D1', question: '**배포 시점** 다시 묻습니다', turn: 4, uuid: 'a4' }])
  const other = addAsked({ ...same, turn: 5 }, [{ id: 'D1', question: '**테이블 이름** 무엇으로?' }], 'a5')
  expect(other.items.map(d => titleOf(d.question))).toEqual(['배포 시점', '테이블 이름'])
  const closed = markDone(other, ['D1'])
  expect(pendingOf(closed)).toEqual([])
  expect(doneOf(closed).map(d => titleOf(d.question))).toEqual(['배포 시점', '테이블 이름'])
})

const PANE = {
  plugin: 'agenda-inbox',
  component: 'Pane',
  requestId: 'agenda-inbox',
  props: {
    title: 'Agenda',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

test('응답의 표식이 패널에 쌓이고 /agenda done 으로 빠진다', async ($, on) => {
  on('command.register', () => ({ value: { command: 'agenda' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.run', () => ({ text: '' }))
  on('ui.toast', () => ({ value: undefined }))
  on('model.complete', () => ({ value: { isAnswered: true, text: '위치 질문', usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, model: 'haiku' } }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.session.append({
    message: { type: 'user', role: 'user', content: [{ type: 'text', text: '첫 질문' }] },
    door: 'prompt',
    origin: { kind: 'composer' },
    uuid: 'u1',
  })
  await $.session.append({
    message: { type: 'assistant', role: 'assistant', content: [{ type: 'text', text: REPLY }] },
    door: 'response',
    origin: { kind: 'model', model: 'test' },
    uuid: 'a1',
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // 미결 결정은 선택지 괄호를 뺀 제목만, 결정이 남은 턴에는 주황색 점.
  expect((await ui.findAll({ type: 'Button' })).map(b => b.text)).toEqual(['● D1 위치는?', 'done', '● D2 탭을 넣을까요?', 'done', '▸ Done 0', '●   1 위치 질문'])
  expect((await ui.find({ type: 'Text', text: /추천 A/ }))?.text).toBe('  턴 1 · 추천 A')

  const result = await $.command.run({
    command: 'agenda',
    args: 'done d1 D9',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 120 },
  })
  expect(result).toMatchObject({ text: '완료: D1\n미결 목록에 없음: D9' })
  expect((await ui.findAll({ type: 'Button' })).map(b => b.text)).toEqual(['● D2 탭을 넣을까요?', 'done', '▸ Done 1', '●   1 위치 질문'])

  // done 버튼으로 남은 D2 를 완료하면 미결이 없어지고, 턴의 점은 완료 표시(✓)로 바뀐다.
  await ui.press({ key: 'done-D2:a1:탭을 넣을까요?' })
  expect((await ui.findAll({ type: 'Button' })).map(b => b.text)).toEqual(['▸ Done 2', '✓   1 위치 질문'])

  // Done 목록은 접혀 있다가 누르면 최근 완료부터 펼쳐진다.
  await ui.press({ key: 'done-toggle' })
  expect((await ui.findAll({ type: 'Button' })).map(b => b.text)).toEqual([
    '▾ Done 2',
    '✓ D2 탭을 넣을까요? · 턴 1',
    '✓ D1 위치는? · 턴 1',
    '✓   1 위치 질문',
  ])
  await ui.unmount()
})

test('강조 중인 행은 주황색 테두리로 감싼다', async ($, on) => {
  // 이동 직후의 상태: 이 행의 lit 값이 true.
  on('state.get', { key: 'lit' }, () => ({ value: { value: 'box', version: 1 } }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>row</Text>
  })

  const row = await $.ui.mount({
    plugin: 'agenda-inbox',
    component: 'AssistantMessage',
    requestId: 'row-a1',
    surface: 'terminal',
    props: { text: REPLY, isFirstOfReply: true },
  })
  expect(await row.drawn()).toMatchObject({ type: 'Box', props: { borderStyle: 'round', borderColor: '#ff9f1c' } })
  expect((await row.find({ type: 'Text', text: /here/ }))?.text).toBe('▼ here')
  await row.unmount()
})

test('시스템 프롬프트 끝에 표식 규칙 절을 붙인다', async ($, on) => {
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: '엔진 소개', scope: 'shared' }] }))
  const composed = await $.prompt.compose({
    model: 'claude-opus-5-5',
    promptModel: 'claude-opus-5-5',
    surfaces: ['terminal'],
    tools: [],
    outputStyle: null,
    traits: [],
  })
  expect(composed.sections.map(s => s.id)).toEqual(['intro', 'agenda-inbox:decision-marker'])
  const rule = composed.sections.at(-1)!
  expect(rule.scope).toBe('session')
  // 규칙 문구의 예시 줄을 파서가 그대로 읽을 수 있어야 한다: 규칙과 파서가 어긋나지 않게.
  expect(parseDecisions(rule.text.replace('[D<n>]', '[D1]'))).toEqual([
    { id: 'D1', question: '**짧은 제목** 질문 한 줄 (선택지: A / B, 추천: A)' },
  ])
})

test('턴 강조는 행에 옅은 배경을 깔고, 맨 위 행에만 here 를 붙인다', async ($, on) => {
  on('state.get', { key: 'lit' }, () => ({ value: { value: 'head', version: 1 } }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>row</Text>
  })

  const row = await $.ui.mount({
    plugin: 'agenda-inbox',
    component: 'AssistantMessage',
    requestId: 'row-a2',
    surface: 'terminal',
    props: { text: '응답', isFirstOfReply: true },
  })
  expect(await row.drawn()).toMatchObject({ type: 'Box', props: { backgroundColor: '#3a2a12' } })
  expect((await row.find({ type: 'Text', text: /here/ }))?.text).toBe('▼ here')
  await row.unmount()
})
