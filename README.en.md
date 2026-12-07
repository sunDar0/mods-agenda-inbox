# agenda-inbox

[한국어](README.md) | **English**

A Claude Code mod that adds an **Agenda tab** next to the conversation.

- Collects the **decisions** Claude asked you for that you haven't answered yet.
- Lists the **turns** so far, each with a short summary title.
- Click an item and the conversation scrolls to that spot.

The goal: a decision request never gets lost, even when a long reply pushes it off screen.

> **Korean only for now.** Claude writes decision requests under a Korean heading (`## 결정 필요`, "decision needed"), and the parser only recognizes that heading. Turn titles are summarized in Korean, and some tab labels are Korean (`턴` = turn, `추천` = recommended).

<br>

## Install

Run this at the Claude Code prompt.

```
/plugin install agenda-inbox --marketplace sunDar0/mods-agenda-inbox
```

- When asked whether to add the marketplace, answer `y`, then pick the install scope.
- From a shell: `claude plugin install agenda-inbox --marketplace sunDar0/mods-agenda-inbox`
- It takes effect **from the next new session**. No extra setup such as editing CLAUDE.md is needed.

<br>

## Screen

![Agenda tab](docs/screen.png)

The Agenda tab is on the right. Claude asked for D1 and D2 under `## 결정 필요` in the conversation on the left, and D1 has been completed with `/agenda done D1`. Turn 1, which only had D1, shows `✓`. Turn 3, which still has the open D2, shows `●`.

| Section | Contents |
| --- | --- |
| **Pending** | Unanswered decisions. One-line title plus `턴 N · 추천 X` (turn N · recommended X) |
| **Done** | Completed decisions. Collapsed by default, click to expand (last 30). `reopen` makes one open again |
| **Turns** | Newest first. Titles are summarized by Haiku (last 100) |

- `●` turn with an open decision
- `✓` turn whose decisions are all done

<br>

## How it works

```mermaid
flowchart TD
    A["Session start"] --> B["Open Agenda tab<br/>register /agenda command"]
    A --> C["Append decision-marker rule<br/>to system prompt"]

    U["User prompt"] --> T["Add turn"]
    T --> H["Haiku summarizes title"]
    H --> TL[("Turns list")]

    C -.-> R["Claude reply"]
    U --> R
    R --> P{"Has ## 결정 필요<br/>- [Dn] lines?"}
    P -- "No" --> X["Skip"]
    P -- "Yes" --> PD[("Pending list")]

    PD -- "done button<br/>/agenda done Dn" --> DN[("Done list")]

    PD -- "click item" --> J1["Scroll to the reply with the decision<br/>orange border + ▼ here, 3s"]
    TL -- "click turn" --> J2["Scroll to that turn's prompt<br/>orange background prompt→reply, 3s"]
```

- The tab's lists are saved with the conversation transcript.
- The dotted line means the rule shapes the format of Claude's replies.

<br>

## Usage

**Completing a decision**
Press the `done` button on the right of a decision you've answered. It moves to the Done list.

**Jumping to a spot in the conversation**
Click an item and the conversation scrolls there and highlights it for 3 seconds.

| Clicked | Scrolls to | Highlight |
| --- | --- | --- |
| Decision | The reply containing the decision | Orange border + `▼ here` |
| Turn | That turn's prompt | Light orange background over prompt through reply + `▼ here` |

Clicking another item turns off the previous highlight immediately.

<br>

## Commands

| Command | What it does |
| --- | --- |
| `/agenda` | Open the Agenda tab |
| `/agenda list` | Show open decisions as text |
| `/agenda done D1 D2` | Mark decisions done (usually you'd use the `done` button) |
| `/agenda auto` | Toggle auto mode (or pass `on` / `off`). Same as the `auto` button at the top of the tab |
| `/agenda clear` | Empty the list |

<br>

## Auto mode

When on, decisions you answer by ID in your prompt are completed automatically. Off by default.

```
d1 추천대로      (d1: go with the recommendation)
d3 A 로 하자     (d3: let's go with A)
```

- Haiku is called only when your prompt contains the ID of an open decision (`d1` or `D1`). It reads the whole prompt and judges whether it is an answer.
- A decision you only asked about, like `d2 는 무슨 뜻이야?` ("what does d2 mean?"), stays open.
- A `자동 완료: D1` ("auto-completed: D1") toast shows when it completes one.
- Answers without an ID ("go with the recommendation") are not judged.
- The on/off setting is saved with the conversation. It stays as is when you resume a session, and starts off in a new session or after `/clear`.

**Accuracy**: measured on 27 real conversations (49 decisions), it got 3 wrong. It took an example sentence (`예를 들어 … d1은 a안이 좋겠어`, "for example … d1, option A") and a counter-question (`d21 저장소명은 … 로할까?`, "should the repo name be …?") as answers. Press `reopen` on a wrongly closed decision in the Done list to make it open again.

<br>

## How decisions are collected

The mod appends the rule below to the system prompt automatically. When Claude needs a decision, it writes one at the end of its reply in this format.

```
## 결정 필요
- [D1] **짧은 제목** 질문 한 줄 (선택지: A / B, 추천: A)
```

In English: heading "decision needed", then `- [D1] **short title** one-line question (options: A / B, recommended: A)`.

- **Only lines in this format** are collected. Nothing is guessed from replies without the marker.
- Examples inside code blocks are ignored.
- A decision with the same ID and the same title is treated as the same decision and replaced with the latest one.

<br>

## Good to know

**Opening the tab**
- The tab opens automatically when a session starts.
- It does not open automatically in a narrow terminal (under 144 columns). Open it with `/agenda`.
- Its order relative to other mod tabs (Flightdeck, etc.) is decided by Claude Code.

**What counts as a turn**
- Prompts you send yourself, and slash skill commands (`/mr dev`, etc.).
- Built-in commands such as `/agenda` and `/clear`, notifications, and prompts sent by other mods are not counted.

**Tab state sent to Claude**
- Each prompt you send carries the tab's open-decision list. You don't see it; only Claude reads it.
- So Claude knows what you did with `done` and `reopen` in the tab, and "show me the remaining decisions" gets the same list the tab shows.
- Nothing is attached when there are no decisions at all, and "none" is sent when they're all closed.

**Storage**
- Lists are saved with the conversation transcript.
- They come back when you resume the session and are emptied by `/clear`.

**Cost**
- Haiku is called once per turn to summarize the title. The cost is included in `/cost`.
- With auto mode on, Haiku is called once more for each prompt that contains the ID of an open decision.
- Sending the tab state adds one line per open decision to each prompt.
- About 10 lines of rules are added to the system prompt. The text is fixed, so it doesn't affect the prompt cache.

**Limitations**
- Right after resuming a session, clicking an earlier turn highlights only the prompt row.
- `AskUserQuestion` choice dialogs are not collected, since work stops until you answer them anyway.
- Handling of items from branches discarded with `/rewind` has not been tested.

<br>

## Development

```sh
claude plugin validate .   # validate
claude plugin test .       # test
```

- Try it in a single session: `claude --plugin-dir <mod folder>`
- Use the dev folder in every session: add `"CLAUDE_CODE_PLUGIN_DIRS": "<absolute path to mod folder>"` to `env` in `~/.claude/settings.json`
  - If you also installed it from the marketplace, the mod loads twice, so use only one of them.

<br>

## License

MIT
