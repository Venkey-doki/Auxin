---
version: 1
slug: "website-src-pages-landing-tsx"
primary_target: "website/src/pages/Landing.tsx"
related_targets: ["website/src/pages/Docs.tsx","website/src/pages/Examples.tsx","website/src/pages/Mcp.tsx","website/src/pages/Developer.tsx","website/src/pages/Download.tsx"]
---

# Surface: Auxin website

Mode: Persuade (landing, MCP, developer), Read (docs, examples), with download as a short task page. React 19 + TypeScript + Tailwind v4 + shadcn + React Bits in `website/`. Replaces the ticket-and-rail website, which the user rejected.

## Brief
- Audience: backend and full-stack developers running 5 to 10 local services, arriving from GitHub or a link.
- Jobs, in order: understand what Auxin does and see it run; build or download it; learn it from docs and worked examples.
- User's words: a proper landing page, no AI-slop colours, the product's own accent, microinteractions, a subtle interactive background, the flow idea expressed indirectly through the design system and background; pages for landing, docs, examples to copy, MCP (a future feature) and the developer.
- Proof: the real app on sample services, embedded live, and one labelled sample request. No users, numbers, quotes or licence are claimed.
- Fixed: colours come from the app (`src/theme.css`); paper is the accent; state colours only mean state. Sample chosen by the user on 2026-12-25 from three working samples.

## Direction contract
THESIS: The visitor's stack is a river system: requests are the current, services are the gauges it passes. Land is what you read, water is where requests travel. It refuses the centred headline over a screenshot and a row of cards.
OWN-WORLD: Flat steel water in five depths, paper land with surveyed coasts, three to five thin lines echoing every shore, hairline currents that bend around land and pointer, drawn gauges with millisecond readings, Archivo set wide for what stands and italic for what moves, JetBrains Mono only for machine output. No glows, gradients, glass or cards.
STORY: The visitor sees a request travel through named services, runs the real app, sees how services are found, started in order and followed, then builds it or opens the docs.
FIRST VIEWPORT: Edge-to-edge moving water. A paper headland enters from the left with the headline in four lines at up to 6rem, the lede and two actions (Build from source opens the commands in place; Watch it run). To the right the river divides round an island holding the sample request's clock and joins again at a queue drawn as a pool; seven gauges print their time as the request passes. Clicking water releases a request.
FORM: River survey chart, position 6 of seven, seed key 03636d19. Raises: one request can be followed from the first screen to the footer; depth only from flat overlapping layers; docs and examples in order of difficulty; every control says what it does.
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
