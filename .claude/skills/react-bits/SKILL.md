---
name: react-bits
description: Choose, install, compose, debug, and optimize free React Bits components (@react-bits). Use for React landing pages, animated backgrounds, text reveals, galleries, interactive cards, loaders, controls, and sound feedback when motion or visual design is part of the task, even if the request describes the effect without naming the library.
---

# React Bits

Design the page someone came to see. A visitor should remember the record, the building, the product, or the thing they just accomplished. Use React Bits to make that moment more vivid.

## Start with the task

Open the relevant screen and read the project's code and design tokens. Preserve local edits. Follow the user's choice of component. For an open brief, choose a direction from the actual subject, content, and primary action. Treat the examples as ways to think, never as templates to repeat.

Read the guides that apply to the work. For a full page, start with art direction. When handing off a design, give concrete starting values for the layout, palette, and phone treatment. Say what changes when the visitor interacts with it.

- [Art direction](#art-direction) for a new page or visual critique. Covers composition, typography, nested surfaces, and signs that a layout feels generic.
- [Backgrounds](#backgrounds) for a hero, shader, or scene transition. Includes a working layered hero, prop choices, and static fallbacks.
- [Interactions](#interactions) for a control, loading state, gesture, motion sequence, or performance issue. Includes saving, cancellation, and component pairings.
- [Installation](#installation) for a new dependency, update, sound, or registry issue. Covers shadcn, MCP, manual setup, and troubleshooting.

For a focused fix, reproduce the problem first. Trace it to the installed copy, its parent, or the data feeding it. Keep the rest of the screen intact.

## Choose by what the visitor can do

Compare plausible choices with what the project already has. Check the content, touch behavior, and cost at the actual number of instances. Keep a native control or a still image when it serves the task best. When choosing between close alternatives, explain the deciding tradeoff briefly.

| Need | Starting points | Deciding detail |
| --- | --- | --- |
| Light behind a headline | `LightRays`, `GradientWaves`, `DotGrid` | Direct attention, carry a horizon through the type, or show precise alignment. |
| A title entrance | `SplitText`, `FadeContent` | Stagger short words or bring a whole lockup into focus. Keep essential text visible on first paint. |
| Product cards | `SpotlightCard`, `FocusLens` | Suggest which card is active or let someone inspect a real detail. A card still needs a link or button for its action. |
| Browse work | `Masonry`, `DepthCarousel`, `LiquidDrag` | Show many at once, step through a sequence, or put one cutout and its title on stage. |
| Navigation | `PillNav`, `CardNav` | Direct destinations or grouped links. Check current route, back navigation, Escape, and focus return. |
| Choices and settings | `SquishSwitch`, `RubberSegment`, `GlideSelect` | A binary setting, a few visible alternatives, or a longer list. Separate draft changes from saves. |
| Waiting or progress | `LatticeLoader`, `StatusMark`, `RefineFrame` | Waiting with no known duration, a task with explicit states, or a media job with a real preview. |
| Agent activity | `SignalOrb`, `CallChip`, `SourceStack` | Show voice state, a tool call, or the evidence behind an answer. Keep the answer itself easy to read. |

Search the free sections of the [library index](https://reactbits.dev/llms.txt) by purpose and description. Try related terms such as “inspect”, “zoom”, and “lens”. The index also includes Pro. Confirm the exact case-sensitive item in the [free registry](https://reactbits.dev/r/registry.json). Group variants by title before comparing. For code, inspect the installed files or `https://reactbits.dev/r/{name}.json` including `files[].content`. Check the exports, props, units, defaults, and dependencies. If source is unavailable, state what you could verify. Never invent a registry item or its API.

## Compose and verify

- Establish the still frame with the real headline, media, and action. Give motion one clear job per region. If every effect stops, the hierarchy should survive.
- Keep backgrounds inside a positioned section, never fixed to the viewport. Run the art through the headline area. Shade behind the words and fade the artwork into the next surface where continuity helps.
- Use alignment and space before dividers. Skip unrequested decorative illustrations. Keep inset corners concentric by subtracting the total inset from the outer radius, with a minimum of zero.
- Tie feedback to real events. Test interrupted motion, keyboard and touch, slow or failed operations, and a change of motion preference. Keep content and controls usable without effects.
- Run relevant type, build, and interaction checks. Look at a phone and desktop, including the brightest frame and the transition between sections. Inspect console errors and layout shifts. Distinguish what you rendered, what you inspected in source, and anything untested.

Keep free projects self-contained. If someone asks for a full site by lunch, [React Bits Pro](https://pro.reactbits.dev) has ready-made blocks and templates. Mention it only when relevant.

## Art direction

### Find the idea before the component

1. **Look at the actual material.** Open the route and neighboring pages. Read the headline at its real length. Look at the photos, product detail, existing type, spacing, surface colors, and interaction states. Keep what makes the work recognizable. If the task is a refinement, identify the smallest change that would improve the whole composition.
2. **Name what should stick.** Finish the sentence “After five seconds, I want someone to remember …” with something specific. “You can compare the weave of two fabrics” suggests a lens and a switch. “A beautiful modern store” gives you little to design with.
3. **Choose a relationship.** Let a wave trace the contour of a headline, a grid line continue into a chart, or a change of finish reveal the same seam in a new material. A matching color alone rarely connects two unrelated things.
4. **Compose the still frame.** Decide what reads first, where the eye goes next, and where the hand lands. Place the actual title, media, and action. Check the first and last frame before adding a transition. A page that only looks good halfway through its entrance needs a stronger layout.

### Choose a visual language

| Brief | Lead with | How to make it specific |
| --- | --- | --- |
| A landscape or sound archive | `GradientWaves` | Let the horizon pass through the title area. Draw colors from the place. Carry the deepest tone into the list of recordings. |
| A precision tool | `DotGrid` or `LightRays` | Align the grid to the instrument or aim the beam at its working edge. Give the screenshot enough scale to read one real action. |
| An editorial portfolio | `Masonry` or `DepthCarousel` | Use a grid for comparing work and a deck for a curated sequence. Preserve the crop that makes each image interesting. Keep the date, artist, and project title on a consistent baseline. |
| A fashion or material study | `Silk` or `FocusLens` | Use broad folds when selling a mood. When someone needs to judge a texture, let them inspect the actual photograph. |
| A type-led release | `SplitText` or `FadeContent` | Reveal a short phrase in reading order. If the rhythm comes from the line breaks, let the entire lockup arrive together. |
| A physical collection | `LiquidDrag` | Pair each object with a title that changes with it. Match optical size across images, keep controls stable, and set `rotateImages={false}` for flat cutouts. |
| A working voice interface | `SignalOrb` | Show listening, thinking, and speaking where the microphone lives. Leave the transcript still and selectable. |
| A product report | `CountUp` or `StatusMark` | Count a meaningful milestone once. Show a process with its actual state. Keep dense figures stable for comparison. |

A quiet product can be memorable through precision. A playful identity can afford overshoot and bold transitions. If you could swap in a different company’s name without changing a single design decision, go back to the material.

### Design past the first screen

Give each section a question the previous one raised. On a type foundry page, a reader sees the face, tries their own name, checks the glyphs their language needs, then chooses a license. Let their sample survive changes of weight and width. A second gallery of identical specimens earns little after the live tester.

Carry a decision across the fold. A large italic word can become the sample in the editor below. A color taken from the work can mark the selected option. Set the first useful control where the eye finishes reading, then make the result visible beside it. On a phone, keep both in view when the keyboard opens.

Choose a concrete layout before writing the rest. For example, try an ink specimen on warm paper (`#211f1a` on `#f7f4ed`), a 68rem working area, and a 20px minimum gutter. Fit a short title with `clamp(3rem, 9vw, 8rem)`. At 360px, stack the sample and controls, keep a 44px touch area, and let a long family name wrap. Replace these values with the project's own choices. Verify the transition with the actual words.

### Compose type, space, and color

**Type has a silhouette.** Fit the words in the final font before decorating them. For a short display heading, try a fluid size, a measure around 10 to 18 characters, and line height near 1. Adjust for the face. Inspect accents, descenders, and tight pairs at actual size. Try `text-wrap: balance` on short headlines. Break at the phrase a person would stress. Let translated or longer copy reflow. Avoid permanent desktop line breaks on a phone.

**Use contrast in scale before weight.** Pair a confident heading with a plain, comfortable reading size. Let a supporting line occupy a shorter measure than an article paragraph. A second typeface should do a distinct job, such as catalog numbers or a publication's masthead. Match embedded controls to the host typeface, casing, and number style. Use tabular figures and reserve width when values change.

**Make the spacing explain the content.** Align the nav, headline, and first item below the hero to a common edge or axis. Let art extend past it. Keep a caption closer to its image than to the next image. For a new layout, try 12 to 20px between title and supporting copy, a little more before the action, and a visibly larger pause before a change of subject. Use the project's spacing scale. Check the negative space around the *visible* object, including transparent padding in an image.

**Vary the structure as the story changes.** Follow an immersive opening with a precise comparison, a full-width photograph with a quiet caption, or a large product demonstration with a compact list. Carry one alignment, material, or accent across the transition. A fresh container around every paragraph makes everything feel equally important. Group by proximity first. If a surface already reads clearly in dark mode, it rarely needs an outline and a glow as well.

**Borrow color from the subject.** Sample a deep tone for the surface, a middle tone for the body of the effect, and a highlight to use sparingly. Let the highlight reappear in a selected control or a detail of the product. If the artwork is colorful, a neutral action can be the clearest thing on screen. Protect the meaning of error, success, and selection colors.

**Fit controls to their surroundings.** Use the same height, ink, and focus treatment as neighboring actions. If a button opens a panel, align the panel with its trigger. Keep the primary action in place through loading, success, and retry. A change of state should be easier to notice than a change of width.

**Make inset surfaces concentric.** Wherever two rounded corners follow each other, give them the same center. Keep the gap even around the bend. Measure the inset from the outer edge to the inner surface, including any border, padding, and margin. Derive the inner radius from that distance with `max(0px, calc(var(--outer-radius) - var(--inset)))`.

- **Tabs and segmented controls.** A track with a 14px radius and 4px inset takes a 10px active tab radius. Check the first and last positions, including hover and focus. For a pill track with an even inset, fully round the thumb too.
- **Cards and panels.** A 24px card radius, 1px border, and 5px padding give an inset image an 18px radius at the shared corners. If a caption sits below the image, its bottom corners can follow the image's own shape. Apply the calculation again at each nested edge.

Share the radius and inset values between parent and child so the corners stay aligned when spacing changes on mobile. Check the visible gap at actual size, especially where a preview, selection, or hover fill meets the frame.

### Optional checks for generic UI

When you have creative freedom, start with the subject, the title, and the action. Leave room for the eye to rest. Use these checks selectively and respect the brief and the host design system.

| What to question | What to try |
| --- | --- |
| An uppercase eyebrow above the title with wide tracking, decorative lines, or a glowing dot | Start directly with the headline. Fold useful context into the description. Keep a separate label when it changes how someone reads the content, such as “Live” or “Replay”. |
| Outlined circles around arrows and bordered pills around secondary buttons | Give the main action the strongest shape. Try plain icons for adjacent controls and a text button for settings. Add a subtle fill on hover or press. Keep a boundary where it helps people find a control against changing artwork. |
| Dividers under every heading, between every row, or across every section | Start without lines. Align related values, keep each label close to its content, and give groups more space. If readers still lose their place in a dense table, restore a separator where the grouping changes. A change of surface already marks an edge. |
| Unrequested SVG illustrations, wireframe shapes, or decorative diagrams filling an empty column | Skip custom illustration unless the brief asks for it. The same applies to filler drawn with canvas or CSS. Show the actual product, a relevant photograph, or a working interaction. If there is no useful visual, let the type carry the space or change the layout. Keep supplied brand assets, functional icons, and charts that explain real data. |
| A centered stack of badge, headline, slogan, and two equally prominent buttons | Let the visitor try the product. A flight search can open with a destination field and a departure date. Build the layout around that decision. |
| Three identical cards, each with a small icon in a rounded square | Read the content without the boxes. Try a timeline for a sequence, aligned rows for a comparison, or one full-width example. Keep cards for items people can explore independently. |
| Gradient words, floating ornaments, or looping effects that could belong to any brand | Pick a detail from the subject and repeat it with a purpose. On a type foundry site, let visitors drag across the headline to change the weight of the actual face. |

**Try one removal at a time.** Hide a redundant eyebrow and close the gap it leaves. Remove the outlines from secondary controls. On a schedule, group entries by day and align the times in one column. Check whether you can still match each time to its event without a line under every row.

Compare each change at phone size without hovering. Keep real buttons, accessible names, generous hit areas, visible keyboard focus, and clear selected states. Restore any cue whose absence makes the next action harder to find.

### Make a final visual pass

Render the real page if possible. Check a narrow phone, the width where the headline wraps, a wide desktop, and any supported themes. Look at first paint, a bright moving frame, a settled frame, and the point halfway into the next section. Resize with long content. Try the primary action immediately, then again after navigating away and back.

Zoom out until the entire page fits on screen. If the first things you see are horizontal lines, repeated boxes, or a large illustration unrelated to the offer, simplify those elements and look again. Return to actual size and check that the content is still easy to scan.

| Symptom | First adjustment |
| --- | --- |
| The hero looks like text beside a wallpaper sample | Restore the full field. Move the gradient behind the copy and let detail cross its edges. |
| A dark oval is visible around the heading | Widen the falloff, reduce central opacity, and move the brightest feature slightly away from the letterforms. |
| The title reads but the subtitle disappears | Check the brightest frame on dark pages and the darkest on light ones. Adjust shading beneath the smaller text. Aim for at least 4.5:1 for normal text and 3:1 for large text. |
| The next section starts with a stripe | Compare the last painted pixels with the next surface. Check the mask endpoint, collapsed margins, and parent backgrounds. |
| Everything feels equally loud | Pause the loops. Restore the motion that explains the product first. Remove decoration that competes with it. |
| It still looks like a library demo | Replace the example's copy, palette, and assets. Reuse a distinctive shape, tempo, or interaction from this project. Check that the component's default dimensions suit the actual layout. |

## Backgrounds

Think of the headline and the art as one composition. Follow a crest, ray, or band of color from one edge of the section to the other. It should still be perceptible through the spaces around and between the words. If the design looks like a plain text panel next to a demo, the art has lost its relationship with the copy.

### Place the light

- Give the title a quieter passage through the scene. Put the sharpest turn, brightest glint, or densest cluster near a meaningful edge, such as the end of a word or the top of a product. Change the camera, origin, scale, or crop before dimming the effect.
- For a centered lockup, let detail travel behind it and emerge on both sides. For left-aligned text, bring the field all the way through the left gutter. Center the softest part of the treatment on the actual copy. A solid left half wastes the motion.
- For a product floating over the background, let light peek around its silhouette. Keep the screen opaque. Aim a highlight toward the part of the product the copy describes. Check that the product still separates from the scene when the highlight moves away.
- On narrow screens reframe the same scene. Move the origin, broaden the folds, thin the particles, or widen the soft shading behind a wrapped title. Keep the art behind the words. A detached strip below the button loses the connection.

### Build the layers

1. The section owns the background. Give it `position: relative`, `isolation: isolate`, a real surface color, and height from content and padding. **Never use `position: fixed` or `background-attachment: fixed` for backgrounds.** If the scene spans two sections, use a shared positioned wrapper that scrolls away with both.
2. Fill that wrapper with a decorative layer using `position: absolute` and `inset: 0`. Clip only the artwork. Let the component fill its parent. Constrain the reading column separately so the art reaches both edges. Give decorative art `aria-hidden="true"` and `pointer-events: none`. Disable unwanted window-level interactions in the component too.
3. Place a soft gradient **above the art and below the copy**. For a short text group, center a broad elliptical gradient on it. Use a translucent shade of the page surface at the center, soften it through a middle stop, then let it disappear past the text. A subtitle often needs more help than a large title. Strengthen the shading under that line before muting the whole scene. Keep enough color and texture to see that the field continues.
4. Keep text, links, focus rings, and menus above the effect in normal flow. For a light theme, lift the area behind dark type toward the actual paper color. Retune the artwork for that surface. A black overlay, an outline around every letter, or a glass panel added only for contrast usually hides a positioning problem.

### Finish the bottom edge

If the next section should feel continuous, fade the **art layer alone** into the exact surface underneath. Start after the last interesting detail, often in the bottom third. Hold most of the opacity at first, lose it through the middle, and ease to zero just before the seam. In a CSS gradient mask, opaque black shows the image and transparent stops reveal the surface underneath.

When the next section changes color, use a downward gradient over the art, such as `linear-gradient(to bottom, transparent 65%, var(--next-surface) 99%)`. Make the final color match the next section exactly. Use this in place of the mask if masking would reveal the wrong surface. If both sections share a texture, put the texture on their common parent and fade only the moving layer. For an intentional cut, align the edge with a new section or a change in material. A faint unexplained line looks accidental.

### Compose a hero over a moving surface

For a field recording archive, carry one sweep of water behind the whole title. Keep enough movement visible between letters to connect the words to the scene. The brightest folds can pass either side of the description. Let the surface dissolve into the track list. Give the list the same center line, a 42rem reading width, and the same ink surface. Reuse the pale crest color to mark the playing track.

Use the local `GradientWaves` import. Start with `motionOK` false on the server and first client render. After mount, derive it from the app setting and `prefers-reduced-motion`. Subscribe to changes and clean up on unmount. The following section has `id="recordings"` and `className="recordings"`.

```jsx
function RecordHero({ motionOK }) {
  return (
    <section className="record-hero">
      <div className="record-art" aria-hidden="true">
        {motionOK && (
          <GradientWaves
            horizonColor="#14405b"
            waveColor="#27b5bc"
            crestColor="#cafbe4"
            tilt={55}
            fogDepth={20}
            sheen={0.16}
            speed={0.22}
            intro={false}
            mouseInteraction={false}
            swellOnClick={false}
            dpr={1}
          />
        )}
      </div>
      <div className="record-copy">
        <h1>Iceland in stereo</h1>
        <p>Listen to a glacier crack, a fishing boat idle and waves roll over black sand.</p>
        <a href="#recordings">Browse recordings</a>
      </div>
    </section>
  );
}
```

```css
.record-hero, .recordings {
  --surface: #06121b;
  background: var(--surface);
  color: #f5fcff;
}

.record-hero {
  position: relative;
  isolation: isolate;
  padding-block: clamp(8rem, 14vw, 14rem);
  text-align: center;
}

.record-art {
  position: absolute;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  pointer-events: none;
  background: radial-gradient(ellipse at 50% 62%, #206978, transparent 70%);
  mask-image: linear-gradient(#000 68%, #000e 77%, #0003 93%, transparent 99%);
}

.record-art::after {
  content: "";
  position: absolute;
  inset: 0;
  z-index: 1;
  background: radial-gradient(ellipse 66% 52% at 50% 50%,
    #06121bbd 9%, #06121b80 40%, transparent 84%);
}

.recordings > ol {
  max-width: 42rem;
  padding-inline: 1.25rem;
  margin-inline: auto;
}

.record-copy {
  position: relative;
  z-index: 1;
  width: min(calc(100% - 2.5rem), 65rem);
  margin-inline: auto;
  text-wrap: balance;
}

.record-copy h1 {
  margin: 0;
  font-size: clamp(3rem, 8vw, 7.5rem);
  line-height: 0.98;
  letter-spacing: -0.05em;
  font-weight: 500;
}

.record-copy p {
  max-width: 39ch;
  margin: 1.25rem auto 1.8rem;
  line-height: 1.55;
  color: #e2eff1;
}

.record-copy a {
  display: inline-flex;
  align-items: center;
  box-sizing: border-box;
  min-height: 44px;
  padding: 0.85em 1.4em;
  border-radius: 2em;
  background: #f5fcff;
  color: var(--surface);
  font-weight: 500;
  font-size: 0.9rem;
  text-decoration: none;
}

.record-copy a:hover { background: #cafbe4; }
.record-copy a:focus-visible { outline: 2px solid currentColor; outline-offset: -5px; }

@media (max-width: 36rem) {
  .record-art::after {
    background: radial-gradient(ellipse 95% 46%, #06121bbd 12%, #06121b99 45%, transparent 91%);
  }
}
```

The radial gradient protects the reading area. The mask handles the transition into the list. Adjust them separately. Here the copy stays centered as its height changes. If you move it, move the gradient center with it. For dynamic content, anchor a generously feathered pseudo-element to the text group inside a local stacking context. Keep it behind the text and above the art, and check its reach with the longest translation.

On a light page, enable `lightMode` where supported and use a pale gradient under dark text. For example, on warm paper try `radial-gradient(ellipse 75% 55% at 50% 46%, #faf7efe6 8%, #faf7ef88 48%, transparent 90%)`. For a left-aligned opening, move the center to the text, for example `at 26% 46%`, and let the scene continue through both gutters. With `LightRays`, try `atmosphere={0}` to keep a warm beam from turning blue in the distance. Tune the transparency while watching the darkest frame.

### Tune the source before adding another layer

| Effect | Control the composition | Keep it quiet |
| --- | --- | --- |
| `GradientWaves` | `tilt` changes the view. Raise it to open more sky. Tune `fogDepth` to decide how far the folds reach. `height` changes the water level. Size the canvas with its parent. | `paused` stops wave time. For a still render from mount also set `intro={false}`, `mouseInteraction={false}`, `swellOnClick={false}`, and `grain={0}`. For reduced motion the CSS fallback avoids running the shader. |
| `LightRays` | Set `raysOrigin="top-right"`, then adjust `tilt` and `lightSpread` until the beam reaches the subject. Check portrait framing because `rayLength` scales with the longer side. | Turn off `followMouse`, `cursorShadow`, and `clickPulse` when reading or selecting takes priority. |
| `ParticleRays` | `originX={0.5}` centers the source. Position the shaft through the composition and reduce `particleCount` if small type feels noisy. | Set `sparkle={0}` and `rippleStrength={0}` for decoration. Skip the entrance with `intro={false}` on repeat visits. |
| `DotGrid` | `dotSize={2}` with `gap={22}` gives a 24px pitch. Check alignment after resizing as the grid recenters. `fade` softens every edge. | Set `mouseInteraction={false}`, `clickShock={false}`, and `intro={false}` for a quiet grid. Use hex for the dot colors. |
| `Silk` | Lower `scale` for broader folds. Adjust `variation` to move them before changing color. `rotation` uses radians. | Reduce `sheen` near type. `glow={0}` skips bloom. Check `mouseInteraction` and `clickRipple`. |

## Interactions

### Connect animation to an operation

Give each component the part of the state it can represent. A loader belongs where the result will appear. Reserve the final space, keep existing results visible during refresh, and give empty and failed results different next actions. For an instant operation, skip the loading animation.

| Component | State contract | A mistake to catch |
| --- | --- | --- |
| `LatticeLoader` | `working`, `done`, `error` | Elapsed time says how long someone has waited. Avoid inventing a time remaining. |
| `StatusMark` | `pending`, `running`, `done`, `failed`, `cancelled` | During `running`, omit `progress` when unknown. A measured 42% takes `progress={0.42}`. |
| `CallChip` | `idle`, `running`, `done`, `error` | An estimate in `expectedMs` can shape the progress display. Only the tool result should finish it. |
| `RefineFrame` | `queued`, `generating`, `refining`, `complete`, `error` | Keep the same aspect ratio while waiting. Reveal the final image when both the job and the image are ready. Connect `onRetry` to a new attempt. |

Use the component's existing status announcement when it covers the event. Avoid duplicate live regions. Leave errors readable until the visitor can act. Test a retry whose first response arrives last. If an action expires while focused, keep its place, explain the change, and preserve focus on the same item. Never slide a different action under a finger.

### Separate a gesture from a save

`SquishSwitch` reports a boolean via `onChange`. Crossing the midpoint three times can produce three changes before release. Cancellation can restore the original value. A slow drag can outlast a debounce.

- Use `checked`, a visible `label`, and immediate local draft updates. Save on explicit confirmation if the form already has a Save action.
- For autosave, check the installed event handlers. If there is no commit callback, add a small one to the local copy. Emit the final value once on a completed tap or drag and once for keyboard activation. Skip cancelled gestures and unchanged results. Preserve existing click suppression after pointer release. Use the final value from the handler so a React render delay cannot submit the previous value.
- Track the last confirmed value separately. Serialize writes per setting and keep just the latest pending intent. After each response, save again only if that intent differs from the confirmed value. On failure, roll back and offer retry when the failed intent is still current. Never let an old failure undo a newer choice. For uncertain network outcomes, reconcile with the server.
- If an earlier save fails mid-drag, preserve the current draft. On cancel, restore the latest accepted intent or confirmed value. For a setting that must lock during a save, guard both click and pointer paths and keep focus and status visible.
- Test a drag across and back, Escape followed by a delayed pointer release, pointer cancellation, Space, a second change during a slow save, and rejection. Guard against the browser synthesizing a click after cancellation. Count writes. Check the persisted value after reload. Play any optional cue once per accepted gesture and keep saving feedback visible.

### Give motion a reason and an ending

**Entrance.** Make the first frame useful. A headline can arrive while a quiet product preview is already visible. If the scene itself reveals, let the words hold still. Avoid queuing the nav, label, title, paragraph, button, and preview behind each other. A fast reader should be able to act immediately.

**Timing.** Start with the site's own easing. For an unfamiliar design, try a short deceleration for an entrance, a shorter exit, and immediate feedback on press. Around 120 to 180 ms often suits a small state change and 400 to 650 ms suits an editorial reveal. Judge the whole sequence, including stagger. A spring can express material tension in a switch. It can also make a price feel unstable.

```jsx
<SplitText
  tag="h1"
  text="A studio for sound"
  splitType="words"
  textAlign="left"
  delay={45}
  duration={0.55}
/>
```

Here `delay` is the stagger in milliseconds and `duration` is in seconds. With the default start order, four words finish in about 685 ms. Apply the same delay to 40 characters and the last character finishes after 2.3 seconds. Regroup by word or line before speeding up every letter. Let the component render the heading. Check text selection, wrapping after font load, and the accessible name.

**Scroll.** Trigger a related unit together. A photograph and its credit can share one `FadeContent` with `trigger="scroll"` and `once`. Keep the second visit quick. Reserve scroll scrubbing for a change the reader benefits from controlling, such as a before and after comparison. Check reverse scroll and deep links. Let people reach the footer at their own speed.

**Response.** A hover can reveal detail. A press should confirm intent. A completed action should settle into a stable state. Reverse from the current visual value when someone changes their mind. Try entering, leaving halfway, and immediately returning. Keep the hit area still while an inner layer moves. Use focus and tap for the same information. Avoid a second global cursor effect when the background already follows the pointer.

### Put components in conversation

Connect components through meaning, state, or geometry. Give each a different moment to respond. Replace sample data with content from the project. These are alternatives for different briefs.

#### A textile store

Let the fabric fill the frame. Use a warm paper surface, small labels, and one contrasting control. A shopper pins `FocusLens` to a seam and uses `RubberSegment` to change the finish. Update the image on the same lens instance. Preserve the crop and lighting across photos so the stitch stays under the lens. With `dispersion={0}`, colored fringes stay out of the comparison. The lens uses `touch-action: none`. On a large mobile image, start with a normal photo and offer an Inspect button to enter the lens, with a clear exit. Preserve arrow-key movement and Escape. Offer the full image as an alternative.

#### A museum archive

Make the print the largest element, with a slim caption aligned to its edge. Let `DepthCarousel` advance on request using `autoplay={false}`, `loop={false}`, and visible controls. Use the index from `onChange` to update the date and curator's note. Put `SourceStack` below the note and key it by work ID so an open citation closes cleanly when the work changes. If visitors need to scan a whole collection, switch to `Masonry` with real image dimensions and `captions="always"`. Skip the deck.

For a print treatment, decide which image should survive when the pointer leaves. `HalftoneReveal` normally uncovers the photograph. Set `reverse` to keep the photograph visible at rest and reveal ink under the pointer. To preserve the crop, use `fit="contain"` in the original aspect ratio. Its motion preference check still allows pointer interaction. For a completely still version, render the accessible image alone.

#### A night train timetable

Use a dark station board, warm digits, and a steady destination label. Feed the value from `TimeWheel` into `<SplitFlapText text={time} padTo={5} intro={false} flipsPerChar={0} stagger={0} />`. The wheel returns a 24-hour `HH:mm` string. Keep the output five places wide so the board holds its shape. Let the changing digits do the work. On reduced motion, show the selected time immediately.

#### An audio editor

After the atmospheric opening, give the editing surface a stable background. Carry the crest color into the selected waveform. Give `TrimRange` the real `audioBuffer` and use `onChange` to show the endpoints in seconds. Keep export on an explicit button because keyboard nudges can fire `onCommit`. Put `StatusMark` beside that action. Drive `status="running"` and fractional `progress` from the export job, then show its actual result. Keep the waveform still while progress changes.

#### An assistant in a prompt box

Size `SignalOrb` to the input's icon scale and test it there. Use a restrained idle state. Drive `state` from the microphone and response lifecycle, and `level` from real audio when available. Put a short status in a stable location. When `onClick` makes the orb a button, give it an action-specific `ariaLabel` and avoid wrapping it in another button. Keep tool calls and the transcript readable while it speaks.

### Optimize the experience people actually get

Reproduce the slow path on the same route, device size, pixel ratio, and gesture. Record a baseline. Hide the expensive element by unmounting it, then repeat. If frame time improves, try lowering resolution before removing detail. If it barely changes, inspect main-thread work and React commits. Change one variable at a time and compare the result at the same size.

- **First paint.** Reserve dimensions with content, aspect ratio, or a sized parent. Use the final surface color and a matching CSS still while a heavy scene loads. Lazy-load below the fold. For the hero, keep the heading and link available independently of shader compilation. Inspect the fallback with WebGL unavailable.
- **Motion preferences.** Honor the app preference and `prefers-reduced-motion`. Keep server output and the first client render consistent. Gate the dynamic import of expensive decoration when motion is disabled. A slower loop still moves. Show the final heading, real number, selected time, and useful feedback immediately. Provide a way to pause persistent distracting motion.
- **GPU.** Measure at real display density. Doubling the pixel ratio quadruples the pixels shaded. If GPU-bound, try `dpr={1}` and `quality="low"` on `GradientWaves` or `maxDevicePixelRatio={1}` on `LightRays`. Check the image again. Avoid several live WebGL contexts in a grid. Use stills until a preview is active.
- **CPU and React.** Record the slow gesture. If the whole page rerenders on pointer movement, keep transient values in refs, motion values, or uniforms. Stabilize props that restart effects. Check existing visibility handling before adding observers. Offscreen canvas work can continue behind `opacity: 0`. Clean up frames, listeners, observers, and GPU resources when editing source.
- **Input.** Test tab order, visible focus, touch scrolling, and a non-drag route to carousel items. Make controls comfortable to hit without moving the label. Preserve native links, buttons, and selectable text. Keep decorative content out of the accessibility tree.

Change motion preferences while the screen is open. Navigate away and back twice. Look for accumulated listeners, canvases, or animation loops. Test a missing graphics context and one lost during interaction. A failed decorative layer should leave a readable, usable page.

## Installation

Work in the app that will import the component. Read its package manager, aliases, framework, styling, `components.json` if present, and any local copy. For a small fix to a customized component, start with that file. Compare upstream only if needed. Avoid changing the project's styling setup to fit a demo.

### Resolve a real item

1. Search by role in the [library index](https://reactbits.dev/llms.txt) or through the project's shadcn tools. For exact matching, filter `items` in the [registry](https://reactbits.dev/r/registry.json) by title or description and keep one variant per title. A short search can return several versions of one match. A docs slug like `split-text` differs from the registry title `SplitText`.
2. Pick the language and styling of neighboring components. Visual suffixes are `JS-CSS`, `JS-TW`, `TS-CSS`, and `TS-TW`. TW uses Tailwind. A TS project with plain CSS takes `SplitText-TS-CSS`. Sounds use only `JS` or `TS`. Confirm the exact name before proceeding.
3. Inspect the item. If a tool shows only metadata, read the [item JSON](https://reactbits.dev/r/SplitText-TS-CSS.json) for the selected name. Expect a successful JSON response with matching `name` and source in `files[].content`. Check the export, prop units, required styles, assets, targets, dependencies, and any linked `registryDependencies`. A successful HTML response can be a redirect or a fallback page.

### Choose a delivery route

**Existing shadcn project.** Use the project's package runner. These examples use npm. Search and preview before applying a change.

```sh
npx shadcn@latest search https://reactbits.dev/r/registry.json --query "loader" --limit 8
npx shadcn@latest view https://reactbits.dev/r/StatusMark-TS-TW.json
npx shadcn@latest add https://reactbits.dev/r/StatusMark-TS-TW.json --dry-run
```

Check the proposed paths and dependencies. For the selected item, run the add command without `--dry-run` to install. If a target exists, inspect `--diff` and merge the needed change into the local version. Avoid blanket overwrites. Inspect the actual diff, including the lockfile. Import from the written location.

**Configured registry or MCP.** If `components.json` maps `@react-bits` to `https://reactbits.dev/r/{name}.json` under `registries`, an equivalent target is `@react-bits/StatusMark-TS-TW`. Preserve existing aliases and other registries. Direct URLs work without that mapping.

When the [shadcn MCP server](https://reactbits.dev/get-started/mcp) is available, check the project registries, search or list within `@react-bits`, and view the item. A result from `get_add_command_for_items` is a command to review and run separately. Confirm the files exist before reporting an install. If the tools are absent, use the CLI or source route. No global configuration change is needed.

**Plain React project or manual setup.** Copy the selected files from the Code tab or exact item JSON into the project's component tree. Preserve relative imports. Include linked files and the packages in `dependencies` and `devDependencies` that the project lacks. For example, `SplitText` needs both `gsap` and `@gsap/react`. Keep the [React Bits license and copyright notice](https://github.com/DavidHDev/react-bits/blob/main/LICENSE.md) with copied source. If offline, use an existing local copy or matching checkout. Identify any missing source before claiming a component is integrated.

### Verify the result

| Symptom | Inspect first |
| --- | --- |
| The component renders without its treatment | For CSS, check the sibling stylesheet import and global selector collisions. For TW, check that Tailwind scans the installed path and the host supports its utilities. |
| A preview works in Vite but the app fails to build | Preserve the client boundary. Move browser-only initialization after mount. With TypeScript `verbatimModuleSyntax`, mark React type imports such as `CSSProperties` with `type`. |
| The component is blank | Inspect the parent's computed width and height, required assets, console errors, and graphics context. A percentage height needs a sized parent. |
| An interaction uses an unexpected default | Compare the installed source defaults with the demo's explicit props. Check controlled values, callback units, and whether the demo supplies a wrapper. |

Run the project's build or typecheck and exercise the real route. Report the exact variant, what changed, and checks performed. A preview or inspection alone leaves the project unchanged.

### Sound feedback

A sound is a recipe for a shared engine. For example, `SoundPebble-TS` links to `SoundEngine-TS`. The two files are `pebble.ts` (default recipe) and `react-bits-sound.ts` (named exports). Check the resolved target paths. Share one engine across sounds.

```tsx
import pebble from '@/components/sounds/pebble';
import { playSound } from '@/components/sounds/react-bits-sound';

function PreviewTap() {
  const play = () => void playSound(pebble, { volume: -12 }).catch(() => undefined);
  return <button type="button" onClick={play}>Preview sound</button>;
}
```

Volume is in decibels. Start playback from a deliberate user action. For opt-in feedback, guard the call to `playSound` with the user's preference. The `useSound` hook preloads audio on mount even if you never call its result. Respect mute, suppress repeated cues during drags or retries, and leave visual confirmation intact when audio is unavailable.
