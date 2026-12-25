---
name: Auxin
description: A local microservice manager where every running service is a ticket clipped to a steel rail, its log printing beneath it.
colors:
  bg: "#121416"
  rail: "#0d0f11"
  surface: "#171a1d"
  surface-2: "#1d2124"
  surface-3: "#252a2e"
  pop: "#1b1e21"
  line: "#24282c"
  line-strong: "#32373c"
  rail-bar: "#3a3f44"
  fg: "#e9e7e1"
  fg-2: "#a7abaf"
  fg-3: "#868c92"
  paper: "#efece4"
  paper-hi: "#fffdf6"
  paper-2: "#e4e0d6"
  paper-line: "#c9c4b8"
  ink: "#1c1d1f"
  ink-2: "#5c5b56"
  ok: "#3fb950"
  ok-ink: "#1d7a33"
  warm: "#f0a43a"
  warm-ink: "#8a5208"
  bad: "#ef5350"
  bad-soft: "#ff8a87"
  bad-ink: "#c0282a"
  idle: "#6b7277"
  idle-ink: "#5f5c55"
typography:
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, Segoe UI, Roboto, Helvetica Neue, sans-serif"
    fontSize: "1.375rem"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "-0.025em"
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, Segoe UI, Roboto, Helvetica Neue, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
    lineHeight: 1.45
    letterSpacing: "-0.025em"
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, Segoe UI, Roboto, Helvetica Neue, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.45
  body-sm:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, Segoe UI, Roboto, Helvetica Neue, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.45
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, SF Pro Text, Segoe UI, Roboto, Helvetica Neue, sans-serif"
    fontSize: "0.6875rem"
    fontWeight: 600
    lineHeight: 1.45
    letterSpacing: "0.05em"
  mono:
    fontFamily: "JetBrains Mono, ui-monospace, SF Mono, Menlo, monospace"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: "18px"
  stamp:
    fontFamily: "JetBrains Mono, ui-monospace, SF Mono, Menlo, monospace"
    fontSize: "0.6875rem"
    fontWeight: 600
    lineHeight: "18px"
    letterSpacing: "0.08em"
  web-display:
    fontFamily: "Archivo Variable, Archivo, system-ui, sans-serif"
    fontSize: "clamp(3.3rem, min(5.95vw, 10.2svh), 6rem)"
    fontWeight: 660
    lineHeight: 0.97
    letterSpacing: "-0.035em"
    fontVariation: "'wdth' 120"
  web-section-title:
    fontFamily: "Archivo Variable, Archivo, system-ui, sans-serif"
    fontSize: "clamp(2rem, 4.1vw, 3.6rem)"
    fontWeight: 660
    lineHeight: 0.97
    letterSpacing: "-0.035em"
    fontVariation: "'wdth' 120"
  web-heading:
    fontFamily: "Archivo Variable, Archivo, system-ui, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 640
    lineHeight: 1.25
    letterSpacing: "-0.025em"
    fontVariation: "'wdth' 116"
  web-lede:
    fontFamily: "Archivo Variable, Archivo, system-ui, sans-serif"
    fontSize: "1.3rem"
    fontWeight: 400
    lineHeight: 1.45
  web-body:
    fontFamily: "Archivo Variable, Archivo, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 400
    lineHeight: 1.5
  web-prose:
    fontFamily: "Archivo Variable, Archivo, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 400
    lineHeight: 1.65
  web-small:
    fontFamily: "Archivo Variable, Archivo, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.5
  web-stands:
    fontFamily: "Archivo Variable, Archivo, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 620
    lineHeight: 1.5
    letterSpacing: "-0.005em"
    fontVariation: "'wdth' 112"
  web-moves:
    fontFamily: "Archivo Variable, Archivo, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 480
    lineHeight: 1.35
    fontVariation: "'wdth' 106"
  web-mono:
    fontFamily: "JetBrains Mono, ui-monospace, SF Mono, Menlo, monospace"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.75
rounded:
  stamp: "3px"
  sm: "4px"
  md: "6px"
  lg: "8px"
  xl: "12px"
  full: "9999px"
spacing:
  "1": "4px"
  "1.5": "6px"
  "2": "8px"
  "2.5": "10px"
  "3": "12px"
  "4": "16px"
  "5": "20px"
  "6": "24px"
components:
  button-default:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.fg}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.md}"
    padding: "0 10px"
    height: "28px"
  button-default-hover:
    backgroundColor: "{colors.surface-3}"
  button-primary:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.md}"
    padding: "0 10px"
    height: "28px"
  button-primary-hover:
    backgroundColor: "{colors.paper-hi}"
  button-danger:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.bad-soft}"
    rounded: "{rounded.md}"
    padding: "0 10px"
    height: "28px"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.fg-2}"
    rounded: "{rounded.md}"
    padding: "0 10px"
    height: "28px"
  button-ghost-hover:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.fg}"
  button-sm:
    padding: "0 8px"
    height: "24px"
  ticket-button-go:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.sm}"
    padding: "0 8px"
    height: "24px"
  input:
    backgroundColor: "{colors.rail}"
    textColor: "{colors.fg}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "0 10px"
    height: "32px"
  ticket-header:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    padding: "12px 12px 10px"
  ticket-header-lg:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    padding: "20px 24px 16px"
  stamp:
    textColor: "{colors.ok-ink}"
    typography: "{typography.stamp}"
    rounded: "{rounded.stamp}"
    padding: "0 6px"
  sidebar-row:
    textColor: "{colors.fg-2}"
    rounded: "{rounded.md}"
    padding: "4px 4px 4px 8px"
    height: "30px"
  sidebar-row-active:
    backgroundColor: "{colors.surface-3}"
    textColor: "{colors.fg}"
  menu-item:
    textColor: "{colors.fg}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: "4px 8px"
    height: "30px"
  popover:
    backgroundColor: "{colors.pop}"
    rounded: "{rounded.lg}"
    padding: "4px"
  segmented:
    backgroundColor: "{colors.rail}"
    rounded: "{rounded.md}"
    padding: "2px"
  segmented-active:
    backgroundColor: "{colors.surface-3}"
    textColor: "{colors.fg}"
    rounded: "{rounded.sm}"
    height: "22px"
  web-button-ink:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    typography: "{typography.web-stands}"
    rounded: "{rounded.sm}"
    padding: "0 20px"
    height: "48px"
  web-button-ink-hover:
    backgroundColor: "{colors.surface-3}"
  web-button-outline:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.web-stands}"
    rounded: "{rounded.sm}"
    padding: "0 20px"
    height: "48px"
  web-button-outline-hover:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
  web-button-on-water:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    typography: "{typography.web-stands}"
    rounded: "{rounded.sm}"
    padding: "0 16px"
    height: "44px"
  web-button-on-water-hover:
    backgroundColor: "{colors.paper-hi}"
  web-frame:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.fg}"
    typography: "{typography.web-mono}"
    rounded: "{rounded.md}"
    padding: "16px 20px"
  web-frame-title:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg-2}"
    height: "48px"
  web-app-frame:
    backgroundColor: "{colors.bg}"
    rounded: "{rounded.lg}"
    height: "580px"
  web-tab:
    textColor: "{colors.ink}"
    typography: "{typography.web-stands}"
    rounded: "4px 4px 0 0"
    padding: "0 20px"
    height: "48px"
  web-tab-hover:
    backgroundColor: "{colors.paper-2}"
  web-tab-active:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
  web-docs-search:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg-2}"
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: "44px"
  web-filter-field:
    backgroundColor: "{colors.paper-hi}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: "0 4px 0 16px"
    height: "48px"
  web-note:
    backgroundColor: "{colors.paper-2}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "16px 20px"
  web-placeholder:
    textColor: "{colors.ink-2}"
    typography: "{typography.web-moves}"
    rounded: "{rounded.sm}"
    padding: "4px 10px"
---

# Design System: Auxin

## Overview

**Creative North Star: "The Pass"**

Auxin is a kitchen expo pass for local services. Every service is a thermal-paper ticket clipped to a steel rail; its log prints downward beneath it like a receipt. The shell is brushed steel, dark and quiet, so the paper tickets and their stamped state marks are the brightest things on screen. A developer glances across the rail and reads the state of the whole stack the way an expediter reads the pass.

The system is dense and desktop-native. Body text is 13px system sans, rows are 30px, controls are 24 to 28px tall, and one mono face (JetBrains Mono) is reserved for machine output: logs, ports, PIDs, indexes, paths, commands, and the stamps. Structure comes from single hairlines and tonal steps of steel, never from stacked cards. Depth exists only where something floats.

Two materials carry meaning. Steel is the room; paper is the thing being worked on. Anything printed on paper switches to the ink palette and the darker state twins, and takes an ink focus ring.

**Key Characteristics:**
- Brushed-steel dark shell in five tonal steps, divided by single 1px hairlines.
- Thermal-paper ticket headers in warm off-white with near-black ink.
- Stamped uppercase state marks in mono, outlined in their own ink.
- Status carried by shape as well as hue: solid, ringed dot, dashed ring, struck ring, hollow ring.
- A stable identity colour per service, always shown as a 3px rounded bar.
- A stable two-digit index per service, set in mono.
- Shadows only on floating layers.

### Website: "The River Chart"
The website (`website/`) is a world of its own that shares the app's colours and its logo, and nothing else of the look. It is a survey chart of a river. The visitor's stack is the river, a request is the current, and every service is a gauge it passes.

**Land is what you read. Water is where requests travel.** Land is flat paper with a surveyed coast. Water is steel in five flat depths, with fine lines that follow each shore and hairlines for the current. Text, buttons and lists stand on land. Gauges, their names, the site's navigation and the last links stand on water.

A page is ordinary HTML with a few marks on it. The chart measures the marked boxes and draws the coast round them, so nobody places a shore by hand. The rules for the marks are at the top of `website/src/chart/measure.ts`.

## Colors

A cool, nearly neutral steel ramp for the shell, a warm paper-and-ink pair for tickets, and four state hues that each have a darker twin for printing on paper.

### Primary
- **Thermal Paper** (paper): the ticket header ground, the primary button, the checked checkbox, and the "new lines" pill. Paper is the system's accent; it marks the thing you act on.
- **Bright Paper** (paper-hi): hover state of paper buttons only.
- **Ticket Ink** (ink): all text on paper, the ticket's Start button fill, and the focus ring on paper surfaces.
- **Faded Ink** (ink-2): secondary text on paper: the index, framework, uptime, PID, inactive ticket buttons.
- **Paper Shade** (paper-2) and **Paper Crease** (paper-line): the command chip inside a large ticket, and hover washes and link underlines on paper.

### Secondary
- **Pass Green** (ok) / **Stamped Green** (ok-ink): running. The hue on steel, the twin on paper and on the enabled switch track.
- **Heat-Lamp Amber** (warm) / **Stamped Amber** (warm-ink): starting, waiting, stopping, and anything that needs the user's attention.
- **Ticket Red** (bad), **Soft Red** (bad-soft), **Stamped Red** (bad-ink): crashed and destructive. bad-soft is the readable red for text and danger buttons on steel; bad at 7 to 15% alpha washes error log lines and destructive hovers.
- **Steel Grey** (idle) / **Stamped Grey** (idle-ink): stopped, exited, queued.

### Neutral
- **Rail Black** (rail): the sidebar, the board lanes behind logs, inputs, and segmented-control tracks.
- **Steel Ground** (bg): the window background.
- **Steel Surface** (surface), **Raised Steel** (surface-2), **Lit Steel** (surface-3): pane backgrounds, default buttons, then hover and selected rows.
- **Popover Steel** (pop): menus, the command palette, and toasts.
- **Hairline** (line) and **Strong Hairline** (line-strong): dividers and control borders. Lanes are separated by a 1px gap showing hairline behind them.
- **Rail Bar** (rail-bar): the flat 2px bar each ticket hangs from.
- **Chalk** (fg), **Dim Chalk** (fg-2), **Muted Chalk** (fg-3): primary text, secondary text, labels and placeholders. fg-3 is the darkest text allowed on steel.

### Named Rules
**The Twin Rule.** Every state hue has a darker ink twin. Use the hue on steel and the twin on paper; a bright hue printed on paper is illegible.

**The Amber Is Attention Rule.** Heat-lamp amber means "in progress" or "look at this": starting and waiting states, a pending-restart banner, a missing command. It is never a focus colour, a selection colour, or a decorative accent.

**The Paper Is the Accent Rule.** The only non-state accent is paper. Primary actions are paper buttons with ink text; there is no blue. The blue in the logo (#7aa2f7) is Auxin's own identity colour, the first of the ten identity colours, shown only as an identity bar; it is never an action or link colour.

### Website colours
The colour values are the app's: both import `src/theme.css`, so a token is changed there and nowhere else. `website/src/index.css` gives them shadcn's names (`--background`, `--primary`, `--border` and so on) once for `.water` and once for `.land`. Put one of the two classes on a part and everything in it follows, down to the focus ring.

- **On land:** paper ground, ink text, faded ink for second-rank text. Paper shade fills hovers, notes and inline code. Rules are paper crease, or a 1.5px ink line above a table, under the tabs and between pages. Controls are ink.
- **On water:** chalk text and dim chalk second-rank text. As text, muted chalk is only for comments in code and the small print under a sample run. Controls are paper.
- **The depths,** from the shore out: lit steel, raised steel, steel surface, steel ground, rail black (`BANDS` in `chart/Drawing.tsx`).
- **Shore lines** are chalk at 70, 50, 35, 23 and 14%, nearest first. The current is chalk at 4 to 18%.
- **The request's line** is paper: 36% where it will go, 90% where it has been. Over land it is ink.
- **Selected text** is ink with paper letters on land, and a 28% paper wash on water.

**The State Colour Rule (website).** A state colour means that state, and nothing else. Amber is a wait or a start, red is a failure, green is the request under way, something running, or a finished copy. The twins hold: amber and green for text on land are the ink twins. A state always has a second sign as well: a word, a cross, a turning dot.

**The Service Colour Rule (website).** Each service has a colour from the app's ten identity colours. It is only ever a small mark: a gauge's ring, or the first 3px of a time bar. It is never text, a button, a link or a ground. The sample request's colours are in `website/src/content/request.ts`, an example's in its own file in `content/examples/`.

## Typography

**Body Font:** system sans (-apple-system, SF Pro Text, Segoe UI, Roboto)
**Label/Mono Font:** JetBrains Mono (with ui-monospace, SF Mono, Menlo)

**Character:** The native system face keeps Auxin feeling like a well-made Mac tool beside the editor. JetBrains Mono is the voice of the machine. Where text came from a process or identifies one (logs, ports, PIDs, paths, commands, indexes, stamps), it is mono. Everything a person wrote, such as names, labels and buttons, is sans.

### Hierarchy
- **Headline** (700, 22px, tight tracking): the service name on a large ticket and the empty-state ticket title. Semibold at the same size titles first-run screens.
- **Title** (600, 15px, tight tracking): the view title in the top bar. Empty-state titles step up to 18px semibold.
- **Body** (400, 13px, 1.45): default UI text, menu items, inputs, and ticket names (in bold).
- **Body Small** (500, 12px): buttons, hints, field labels, secondary metadata.
- **Label** (600, 11px, 0.05em tracking, uppercase, fg-3): section heads in the sidebar (Flows, Groups, Services) and pane headers (Start order, Logs). It labels a region; it never sits above a headline.
- **Mono** (400, 12px, 18px fixed line): log lines, at 11px for ticket metadata and sidebar last-log lines. Numerals are tabular.
- **Stamp** (600 mono, 11px, 0.08em tracking, uppercase): state marks on tickets, 12px on a large ticket.

### Named Rules
**The Machine Speaks Mono Rule.** Mono is for what the machine printed or uses as an identifier. Never set UI prose or headings in mono.

**The Small Scale Rule.** The ramp runs from 11px to 22px. Nothing in the app is display-sized; hierarchy comes from weight and material, not size. This rule governs the app; the website has a scale of its own, below.

### Website type
**Font:** Archivo Variable, upright and italic, with its width axis. **Mono:** JetBrains Mono 400 and 600.

Three utilities in `website/src/index.css` carry the voice. Width and slant say what a thing is:
- **`display`** (660, 120% wide, -0.035em, 0.97 line): titles.
- **`stands`** (620, 112% wide, -0.005em): what stays in place. Services, controls, table heads, the name in front of a sentence.
- **`moves`** (480 italic, 106% wide): what moves or waits. Requests, waits, hints on the water, the word "planned".

Sizes in use:
- **Page title** (`display`): up to 6rem on the start page, 5.4rem on Download and MCP, 5.25rem on Examples, 4.25rem in the docs, 4rem on an example. On a phone most of them go down to 2.35 to 2.7rem.
- **Section title** (`section-title`): clamp(2rem, 4.1vw, 3.6rem).
- **Heading in a text** (640, 116% wide, -0.025em): 1.75rem. The one below it is 1.25rem (112% wide). Both are in `components/doc.tsx`.
- **Lede:** 1.3rem at 1.45 in the docs and examples, 1.1875rem on the other pages.
- **Body:** 1.0625rem (17px), at 1.5 beside a chart and 1.65 in the docs and examples.
- **Small text:** 15px on land and 14 to 15px on water. Names of gauges are 15 to 17px on a wide page.
- **Mono:** 13px at 1.75 in frames, 12.5 to 14px for readings, file names and paths. Inline code is 0.86em.

**The Machine Prints Mono Rule (website).** Mono is for what a machine printed or reads: commands, files, paths, times, tokens. Service names are in Archivo, and so are shortcut keys. A reading shown as a figure, such as the request's clock, is set in Archivo like a title, with tabular numerals.

**The Written Size Rule (website).** Tailwind's named sizes (`text-sm`, `text-base` and so on) come from the app's `theme.css` and are small: `text-base` is 13px. On the website write the size out, as every part does, also when you use a shadcn component.

The page is not shown until its letters have loaded, or for 1.5s at the most (`main.tsx`), because the coast follows the text.

## Layout

A two-column desktop grid: a fixed 272px sidebar on rail black, then the main view. Every main view starts with a 52px top bar that doubles as the window drag region, divided from the content by one hairline. Pane headers below it are 44px.

The board is the core layout. Lanes are at least 320px wide and sit in a horizontal row, scrolling sideways when they overflow. Each lane stacks the 2px rail bar, the paper ticket, then the log filling the rest of the height. Lanes are separated by a 1px gap that shows the hairline colour behind them. The grid layout uses two columns with rows of at least 320px. When lanes overflow the window, an index strip of every ticket's state appears above the rail, so a crash in an off-screen lane is still visible.

Spacing is on a 4px base. 4, 6, 8 and 12px do most of the work inside rows and controls; 16, 20 and 24px pad panes and large tickets. Settings content is capped at 720px and empty states at 460 to 560px.

### Website layout
**The marks.** `data-land` on a box draws land under it: `right` (the default) and `left` run off that edge of the page, `full` runs from side to side, `island` has water all round. Give the same element the classes `land relative`. `data-way` is a point the request's line passes through; use `<Way>`, and place it on water. `data-keep` is lettering on water that the current keeps off. `data-apart` puts water between two lands on the same side, `data-strait` pulls the river straight, and `data-land-narrow` names another form for narrow pages. A new page is a `<ChartPage>` with these marks in it. The start page alone also has `data-spring`, `data-lock`, `data-moor`, `data-fold` and `data-hero`.

**Breakpoints,** and what changes at each:
- **640px** (`sm`): the left margin of a narrow page grows from 46px to 80px.
- **768px** (`md`): the site's links stand in the header instead of behind Menu. Page margins go from 20px to 5vw.
- **896px** (`beside`, 56rem): the start page's island stands beside the headland, no longer below it.
- **1200px** (`wide`, 75rem): there is room for a river in either margin. Lands go left and right and the river changes sides between them. The docs' menu and an example's route stand beside the text. Below this there is one river, in the left margin, and a land that leaves it no room becomes `full`.
- **1320px:** the docs' "On this page" stands beside the text instead of behind a button.

The two are also asked for in the code that draws the chart, in rem like in the style sheet: `isWide` in `chart/banks.ts` and `landingWorld` in `chart/landing.ts`. Change them together with `index.css`.

**Room for the river.** The coast keeps 64px from the text on a wide page, 22px below 1200px and 14px below 600px. Leave about 200px or more of water above a land that follows one on the other side; the pages use 14 to 20rem of padding there. Below 1200px a land beside the river needs a left margin of 46px (`pl-[2.9rem]`), and 80px from 640px on. The first 78px of a page belong to the navigation.

**Lines of text.** A lede or paragraph beside the chart is held to about 32 to 38rem. The reading column of the docs and examples is 42.5rem (680px), with paragraphs and lists at 66ch at the most. `<Prose>` sets the space in it: 1.5rem between parts, 1rem from a paragraph to its list, 4rem above a section.

**The docs.** On a wide page the menu stands in a 344px strip of water on the left and stays while the text scrolls; all the rest is land. On a narrow page the water is the strip behind the header, and a bar with All pages, Search and On this page stays at the top of the window. **An example** has its text on the left and its route on open water at the right, where it stays in the window. On a narrow page the route is an 84px strip of water across the text, which stays at the top.

## Elevation & Depth

Flat by default. Depth on the shell comes from tonal steps of steel (rail, ground, surface, surface-2, surface-3) and single hairlines, not shadows. The paper tickets read as raised because of their material and brightness, not because of a shadow.

### Shadow Vocabulary
- **Popover** (`box-shadow: 0 12px 32px rgb(0 0 0 / 0.5), 0 2px 6px rgb(0 0 0 / 0.3)`): menus and pickers.
- **Toast** (`box-shadow: 0 10px 28px rgb(0 0 0 / 0.45)`): bottom-right notifications.
- **Palette** (`box-shadow: 0 24px 64px rgb(0 0 0 / 0.6)`): the command palette.
- **Floating pill** (`box-shadow: 0 6px 18px rgb(0 0 0 / 0.45)`): the "new lines / Latest" jump pill over a log.

### Named Rules
**The Only Floaters Cast Shadows Rule.** A shadow means the element floats above the window: popovers, the palette, toasts, the log jump pill. Panes, tickets, rows and cards never cast one.

**The Single Hairline Rule.** Regions are divided by one 1px hairline. Never double a border by nesting bordered cards.

### Website depth
Flat layers only. The website has no shadows, glows, glass or cards, and no gradient that can be seen. Depth is one flat tone lying over another: water in five steps, land over water, and steel set into land for a terminal, a file or the app. Lines never add height; they follow a shore. On the start page the edge of each depth also has a 1px strong-hairline rim, and on the inner pages it has none.

What opens over a page is a flat sheet too. The menu, the docs' pages and the search have no shadow, and what lies under them is only darkened (rail black at 62%, `index.css`). shadcn's parts bring shadows and blur with them: take these off when you add one.

## Shapes

Small, tight corners: 3px on stamps and checkboxes, 4px on icon buttons, menu items and ticket buttons, 6px on buttons, inputs, rows and step cards, 8px on popovers and toasts, 12px on the command palette. Fully round shapes are reserved for status marks, the switch, the flow step number, the identity bar, and the log jump pill. Ticket headers are square-edged; they hang flush from the rail bar.

The stamp is the signature form: a 1.5px outline in the stamp's own colour (currentColor) around an uppercase mono label, upright, with a status mark leading.

### Website shapes
Two kinds of form, kept apart. What belongs to the river is drawn and a little irregular: coasts, shore lines, pools, the line of the request. What belongs to the page is straight and tight: 3px on inline code, copy and close buttons, 4px on buttons, tabs and fields, 6px on frames and notes, 8px on the app's window. Circles are for gauges and for the numbers of a list of steps.

A land has no border, no radius and no shadow. Its box is the text on it, and the coast is drawn round that.

A dashed outline (1.5px) means that something is not there yet. Nothing else is dashed.

## Components

### Logo: "The clip" (website and app icon)
A paper ticket hanging from the steel rail, drawn flat in five rectangles on a 64 grid: a 52x5 rail bar (1.5 radius) in rail-bar, a square 34x34 paper ticket hung from it, a 5x20 fully rounded identity bar in Auxin blue (#7aa2f7), and two ink rules standing for the name (ink) and the metadata row (ink-2). The favicon sets it on a steel-ground tile with a 14 radius. The mark is never tilted, outlined, shadowed or recoloured, except for the rail on the website.

On the website (`website/src/components/Logo.tsx`) the mark has no tile and its rail is muted chalk (fg-3), so that it shows on water. Beside it stands the name "Auxin" in Archivo (680, 120% wide, -0.03em), not in capitals: 1.35rem beside a 27px mark in the header, 2.5rem beside a 42px mark in the footer. The mark sits 10% higher than the middle, so that the ticket and not the rail is level with the name. Together they are one link to the start page. The logo always stands on water.

### Buttons
Compact and quiet; the paper button is the only loud one.
- **Shape:** gently rounded (6px), 1px border, 28px tall (24px small), 10px horizontal padding (8px small), 14px icons with a 6px gap.
- **Primary:** paper fill, ink text, semibold. Used for the one main action of a view (Run flow, Open folder, Restart).
- **Default:** raised steel fill, strong hairline border, chalk text; hover lifts to lit steel.
- **Danger:** raised steel with soft-red text; hover adds a red border at 40% and a red wash at 10%.
- **Ghost:** transparent, dim chalk text; hover fills raised steel.
- **Press / Disabled:** pressing nudges the button down 1px; disabled drops to 45% opacity.
- **Focus:** a 2px paper outline at 1px offset (ink on paper surfaces).

### Icon Buttons
- **Shape:** 26px square (22px small), 4px radius, 15px icons (13px small), dim chalk.
- **Hover:** lit steel fill, chalk icon. Toggle buttons expose `aria-pressed` and sit on lit steel when on.

### Ticket Buttons
- **Style:** printed on paper. Inactive buttons are faded ink and get a paper-crease wash on hover. The Start button is an ink fill with paper text, 24px tall with a 4px radius, and goes black on hover. For a service that runs outside Auxin it stands in for Stop at 40% opacity, and pressing it says why.

### Inputs / Fields
- **Style:** rail-black fill, strong hairline border, 6px radius, 32px tall, 13px text, fg-3 placeholder.
- **Focus:** the border turns paper at 70% and the fill darkens; no outer ring.
- **Fields:** a 12px semibold fg-2 label above the input, with an optional 12px fg-3 hint below it, 6px apart.

### Segmented Control
- **Style:** a rail-black track with a hairline border, 6px radius and 2px padding. Segments are 22px tall. The active segment is lit steel with an inset 1px strong-hairline ring; inactive segments are fg-3 text.

### Navigation (Sidebar)
- **Style:** rail-black column on the left, holding the workspace switcher, a "Jump to…" field with a shortcut key cap, then the Flows, Groups and Services sections under uppercase labels.
- **Rows:** 30px minimum, 6px radius, dim chalk text. Hover fills raised steel; the active row is lit steel with chalk text.
- **Service rows:** a status mark, the 3px identity bar, the name, and the last log line in 11px mono beneath it (soft red when crashed). A row action (start or stop) sits at the right. A start action hovers to paper with ink; a stop action hovers to a red wash.
- **Footer:** when anything is live, a running count with a green dot and, unless everything runs outside Auxin, a small danger "Stop all".

### Menus and Popovers
- **Style:** popover steel, strong hairline border, 8px radius, 4px padding, popover shadow, entering with a 150ms drop-in. Items are 30px with a 4px radius and turn lit steel on hover or when active. Separators are a single hairline. Group labels use the uppercase Label style.

### Ticket (Signature Component)
The service's name plate, clipped to the rail.
- **Structure:** a 2px rail bar above a square-edged paper header. On the left are the identity bar, the two-digit mono index, the bold name, and a mono metadata row (underlined port link, framework, uptime, PID, exit code). On the right are the stamp and the ticket buttons.
- **Sizes:** small on the board (12px padding, 13px name); large on the service page (20 and 24px padding, 22px headline name, plus the command shown as a paper-shade chip).
- **Stamp:** an outlined uppercase mono state mark in the ink twin of its state colour. It plays a 280ms press-in (from 1.35x scale and transparent to flat) only when the state actually changes, never on mount. Reduced motion collapses it to an instant change.
- **Log beneath:** 12px mono on rail black with an 18px line. Error lines get a 7% red wash, system lines are italic fg-3, and search hits are marked with 30% amber.

### Status Mark
Status is carried by shape as well as hue. Running is a solid dot, or a dot in a ring when the service runs outside Auxin; starting, waiting and stopping are a dashed ring that spins slowly (2.4s); crashed is a ring struck through; stopped and exited are a hollow ring; queued is a fine dotted ring. On steel it uses the state hue; inside a stamp it uses the stamp's ink.

### Identity Bar
Each service has a stable colour from a fixed set of ten. It is always shown as a 3px-wide, fully rounded vertical bar beside the name: in sidebar rows, on tickets, in flow steps, in the service picker and in the merged-log legend. In a merged log the service's tag text takes the same colour.

### Flow Step
A numbered list joined by a 1px strong-hairline order line. Each step has a 24px round number in its state colour, and a step card with a 6px radius, a hairline border, and a small paper header (identity bar, bold name, move and remove controls), with the wait condition and step state below on steel. A group's Start order panel uses it for services: those that start at the same time share one number, joined to it by a short branch of the order line.

### Website: gauge
The mark of a service, a store or any stop: a ring on the water (`components/Ring.tsx`). The ring has a radius of 8.5px, a rail-black middle and a 3px dot.
- **Still:** dim chalk ring (1.5px), muted dot.
- **Lit:** a 2.5px ring in the service's colour, or paper if it has none, with a paper dot. As it lights, one thin ring runs out from it and fades (0.9s).
- **Waiting:** amber ring, with "waiting" and the time beside it.
- **Failed:** red ring with a paper cross in place of the dot. The 404 page's gauge is red, and says "404, no route" beside it.
- **Planned:** the ring is dashed.

Its lettering stands beside it with `data-keep`: the name in `stands`, below it a reading in mono or a short remark in dim chalk.

### Website: pool
A queue (`components/Pool.tsx`): three uneven rings one inside the other, wider than high. Dim chalk when still, paper when the request has passed. While a message waits in it the rings are amber and one amber dot turns in it.

### Website: way and head
The way is the one line of the request on a page. It goes through every `<Way>` in the order of the page, finds its own path between them by water, and ends at a gauge in the footer if the page gives the footer an `end`. The 404 page's line ends at its red gauge. It is thin paper where it will go and brighter where it has been. A page needs two or more `<Way>` for a line; `bend` makes one that only turns the line, with no ring.

The head is the request itself (`components/Head.tsx`): a green dot (5.5px radius) in a rail-black ring. It is the only thing that travels on a line. On the start page a bright streak follows it.

### Website: lock gate
A service that waits for another is a gate across the river (`landing/Locks.tsx`): two leaves, each hung from a post on its shore. Shut is dim chalk, starting is amber, open is paper and swung upstream. The line of the request stops at a shut gate and the water below it stands still.

### Website: buttons
Variants and sizes are in `components/ui/button.tsx`. All text on them is `stands`.
- **Ink** (on land): ink fill, paper text, lit steel on hover. The one main action of a part.
- **Outline** (on land): 1.5px ink outline, ink text; hover fills it with ink. The action beside it.
- **Paper** (on water): paper fill, ink text, bright paper on hover, 44px tall. It sends a request through an example.
- **Ghost:** no ground until hover. Copy, Close, Clear, and the choices of a list, where the chosen one is ink with paper text.
- The first two are 48px tall with 20px padding (`size="page"`) and a 4px radius. In the docs' bar they are 44px, copy and close buttons are 40px. Pressing moves a button down 1px; a disabled one is at 50%.
- A button says what it does, and changes its words with the state: "Start the stack", "Stop the stack".

Links in a text are underlined, 1px thick at 40% of the text's colour, in full on hover (`link` in `index.css`). There is no link colour. An arrow behind a link moves 4 to 6px on hover.

### Website: frame for commands and files
Steel set into the land (`Frame` in `components/Commands.tsx`): steel-ground fill, 6px radius, a 48px title bar in steel surface with a hairline under it, 13px mono with 20px side padding. The title is the file's name in mono, or "Terminal" in Archivo. Copy stands at its right, says "Copied" with a green check for 2.2s, and copies the lines as they are. Comments are muted chalk. Long lines break and are set in; only what has columns scrolls sideways. There is no `$` in front of a command.

Use `<Commands>` for commands, and from `components/doc.tsx` `<CodeFile>` for a file, `<Terminal>` for a command with what it prints, `<Sample>` for something only to look at. The start page has its own form without a title bar (`BuildCommands`).

### Website: parts of a text
The docs and examples use the parts in `components/doc.tsx` and nothing else. Tables have a 1.5px ink line under the head and paper-crease lines between rows; on a phone, a table with sentences or a third column becomes short paragraphs. Notes are paper shade with a 6px radius, one or two on a page. Steps are numbers in 28px ink circles joined by a 1px ink line. Keys are bright paper with a paper-crease border.

### Website: docs menu
One river down the left side of the menu and a branch to every page (`chart/Tributaries.tsx`, on React Bits' BranchedMenu). Rows are 40px, 15px text, dim until pointed at. The way to the page you are on is a bright paper line that ends in an open ring, and one green head runs down it and stays there. Groups open and close. On a narrow page the menu is in a sheet from the left.

"On this page" is the same idea on land: small ink circles on a line, the current one thick. A page change stands at the end of the text, under a 1.5px ink line.

### Website: search and filter
Search (`components/DocsSearch.tsx`) opens from its button or with Cmd K or Ctrl K. It is a 38rem sheet of steel surface with a 6px radius, a 52px field with a line under it, and rows of at least 40px. Without a word it lists all pages; with one, the best answer is first and the word that was found is bold. When nothing is found it says so and what to try. The filter on "Everything Auxin does" is a 48px field on land with a 1.5px ink border and a count of what is left.

### Website: tabs
For choosing a system on Download (`pages/Download.tsx`): 48px tabs on a 1.5px ink line, square at the bottom and 4px round at the top. The chosen one is ink with paper text, and the visitor's own system says "yours" in `moves`.

### Website: navigation and footer
The header (`components/SiteNav.tsx`) is 76px tall, stands on the water with no ground of its own, and scrolls away with the page. The logo is at the left. The links are at the right, 15px at 560 and 106% wide, 44px tall. Hover underlines, and the current page has a 2px underline. On a wide docs page the links stand on land and are ink. Below 768px a Menu button opens a paper sheet from the top, with the links at 1.6rem.

The footer (`components/Footer.tsx`) is the last water of every page: large logo, the same links underlined, one line about the app, and the gauge where the page's line ends. In the docs it is a quiet row of links on land, under a paper-crease line.

### Website: app frame
The real app on sample services, in an iframe (`landing/AppSection.tsx`): steel ground, 8px radius, 440, 500 or 580px high (from 640 and 1200px). Below 420px of width it is drawn at 420px and made smaller, never cut. Two buttons above it start it and follow a request. A gauge beside it shows whether it is running. Say near it that the services are made up.

### Website: planned and missing things
What does not exist yet is dashed: a planned gauge, a planned way (7px on, 6px off), the name of a planned tool. It also says "planned" in words. A dashed box with a hint in `moves` stands for a fact that somebody has still to fill in (`developer/Hint.tsx`). It shows in the dev server only; the build leaves it out.

### Website motion
Only the request, the water and the answer to a press move.
- **Start page** (`chart/engine.ts`): the current runs, and bends away from the pointer within 140px. One request sets out by itself 0.7s after the page has settled. A click on water in the first screen sends another; further down the page a drop only drifts on. Times count up with the request.
- **Inner pages** (`chart/StillRiver.tsx`): the water is still. The line follows the reader down the page, a little below the middle of the window, and rests when they do. Within 150px of a mouse the drawn lines brighten.
- **Gauges** answer in 0.9s, a reading comes in from the left in 0.4s, a lock gate swings in 1.1s, a waiting dot turns every 2.6s. The bright line to a docs page is drawn in 0.6s and its head takes 3.4s.
- Things that start by themselves do it once: the first request, the app, the sample group, the first question on the MCP page.

**With reduced motion** nothing travels, and nothing is missing. Lines are drawn whole, gauges are lit, gates stand open and times show their last value; there is no head on a line, the current is only drawn, and nothing brightens at the pointer. The app and the sample group wait for a press, and a press shows its result at once. On the start page the readings of a new request appear one after another. CSS animations and transitions take 0.01ms, and scrolling jumps.

### Website focus and keyboard
- The ring is 2px solid with 3px of space: ink on land, paper on water. It is set once in `index.css` and wins over a component's own ring. Where a ring would be cut off, it moves inside.
- "Skip to the page" is the first stop on every page, and "Skip the app" comes before the app's window.
- A link moves the focus to its section or to the start of the new page. A closed sheet or search gives it back to where it came from.
- Escape closes the search, the sheets, the section list and the open build commands, and empties the filter. Arrow keys move between tabs.
- All that a click on water does has a button too, and what hovering shows also shows on focus.
- The chart is hidden from screen readers. What it shows is also a list, and results are spoken once.
- Buttons, tabs, fields and menu rows are at least 40px tall, and 44 to 48px where there is room.

## Do's and Don'ts

### Do:
- **Do** put a service's state on paper as an outlined uppercase mono stamp in the state's ink twin (ok-ink, warm-ink, bad-ink, idle-ink).
- **Do** pair every status hue with its StatusMark shape so state reads without colour.
- **Do** show service identity as the 3px fully rounded identity bar, and the index as a two-digit mono number.
- **Do** hang every ticket from a flat 2px rail-bar (#3a3f44) and divide lanes with a 1px hairline gap.
- **Do** wrap paper surfaces in `.on-paper` so focus rings turn ink; on steel the focus ring is a 2px paper outline.
- **Do** keep amber for in-progress states and things that need attention.
- **Do** animate a stamp only when its state changes, and keep the reduced-motion guard.
- **Do**, on the website, put everything that is read on land and everything that travels on water, and mark the boxes instead of drawing a coast.
- **Do**, on the website, begin a new page with `<ChartPage>`, and a new page of text with the parts in `components/doc.tsx`.
- **Do**, on the website, let one line join a page's gauges, in the order in which they are read.
- **Do**, on the website, set what stays in place in `stands` and what moves or waits in `moves`.
- **Do**, on the website, call sample data a sample, and say "planned" in words beside anything dashed.
- **Do**, on the website, show the end state at once under reduced motion.

### Don't:
- **Don't** use amber for focus, selection, toggled controls or decoration.
- **Don't** cast shadows from panes, tickets, rows or cards; shadows belong only to popovers, the palette, toasts and the log jump pill.
- **Don't** stack bordered cards inside bordered panes; one hairline divides one region.
- **Don't** set UI prose, names or headings in mono; mono is for machine output and identifiers.
- **Don't** print bright state hues on paper or ink twins on steel.
- **Don't** tilt the stamp or add gradient clips or perforation edges to tickets; the finish review removed all three, and the ticket is now a flat paper header on a flat rail.
- **Don't** use the logo blue (#7aa2f7) for links, buttons or focus; it is an identity colour.
- **Don't** introduce text darker than fg-3 (#868c92) on steel.
- **Don't**, on the website, give a land a border, a radius or a shadow, or lay out cards.
- **Don't**, on the website, use shadows, glows, blur or visible gradients, also not those that come with a component.
- **Don't**, on the website, use a state colour or a service's colour as decoration, for text that is not a state, or for a control.
- **Don't**, on the website, draw anything dashed that already exists.
- **Don't**, on the website, bring in the app's tickets, rail, stamps or uppercase labels. Only the logo and the app in its frame have them.
- **Don't**, on the website, make the water of an inner page run, or let anything move without a request, a reader or a press behind it.
