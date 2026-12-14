# Architecture

This project is a photography portfolio built with **Svelte 5**, **SvelteKit** (deployed on Cloudflare via `@sveltejs/adapter-cloudflare`), and **Anime.js v5** (with `@animatorkit/editor` in development).

The app is intentionally small in concept: it consists of **three screens**, **one shared media/data pipeline**, and **two shared-element transitions**.

---

## 1. High-Level Mental Model

```mermaid
flowchart LR
    Home["/ (Portfolio Switcher)<br/>3D cover carousel"]
    Gallery["/[trip] (Trip Gallery)<br/>Hero banner + justified photo grid"]
    Viewer["/[trip]/[photo] (Photo Viewer)<br/>Full-screen lightbox overlay"]

    Home <-->|"Cover-to-banner portal flight<br/>(portfolio-transition)"| Gallery
    Gallery <-->|"Thumbnail-to-lightbox hero flight<br/>(viewer/hero-flight + GalleryHandoff)"| Viewer
```

| Route | Screen | What stays mounted |
| --- | --- | --- |
| `/` | **Portfolio Switcher** | Full-viewport 3D horizontal carousel of trips |
| `/[trip]` | **Trip Gallery** | Lives in `src/routes/[trip]/+layout.svelte` so the banner and photo grid stay mounted underneath when a photo is opened (preserving scroll position and thumbnail coordinates) |
| `/[trip]/[photo]` | **Photo Viewer** | Renders as a child route on top of the mounted `[trip]` layout |

---

## 2. Folder Structure

The codebase is organized **feature-first**. Routes in `src/routes/` are thin shells that wire SvelteKit data and navigation into self-contained feature folders under `src/lib/features/`.

```text
src/
├── app.css                          # Theme tokens, Google Sans @font-face, global reset, .round-button
├── app.html                         # Document shell + early image data-loaded listener
├── hooks.server.ts                  # Dev-only injection of the Anime.js Editor boot scripts
│
├── routes/                          # Thin SvelteKit route shells
│   ├── +layout.server.ts            # Fetches the trips manifest for all routes
│   ├── +layout.svelte               # Back button, footer, Safari theme sync, portfolio route transition hook
│   ├── +page.svelte                 # Renders <PortfolioSwitcher />
│   ├── +error.svelte                # Error fallback page
│   └── [trip]/
│       ├── +layout.ts               # Resolves active trip by slug
│       ├── +layout.svelte           # Sets GalleryHandoff context; renders <TripHeroBanner />, <PhotoGrid />, children
│       ├── +page.svelte             # Intentionally empty (gallery lives in +layout.svelte)
│       └── [photo]/
│           ├── +page.ts             # Resolves active photo, index, prev, next
│           └── +page.svelte         # Renders <PhotoViewer />
│
└── lib/
    ├── content/                     # Portfolio data model & manifest fetching
    │   ├── types.ts                 # Photo, Trip, getCoverPhoto()
    │   ├── index.ts                 # Fetches & caches R2 manifest.json, merges local placeholders
    │   └── placeholders.ts          # Local placeholder trips for multi-portfolio development
    │
    ├── media/                       # Responsive image URLs & progressive rendering
    │   ├── images.ts                # R2 URLs, srcset, layout-matched sizes, SVG blur-up, preloading
    │   └── Photo.svelte             # Blur-up placeholder + light sweep -> fade-in <img>
    │
    ├── motion/                      # Shared math, spring physics & DOM transform utilities
    │   ├── math.ts                  # clamp, clamp01, lerp, midpoint, rubberBand, computeCoverSize
    │   ├── physics.ts               # CSS linear() springs, SpringValue, VelocityTracker, Anime.js spring helper
    │   └── dom-geometry.ts          # Layout center, box-to-box transforms, reading/writing CSS transforms
    │
    ├── navigation/                  # Browser & platform glue
    │   ├── history.ts               # Tab history tracker so Back steps backward instead of pushing duplicates
    │   └── safari-theme.ts          # iOS Safari light/dark address bar tint sync
    │
    ├── dev/                         # Dev-only Anime.js Editor bootstrap (stripped in production)
    │   ├── editor.ts
    │   └── editor-boot.ts
    │
    └── features/                    # One folder per major UI feature or cross-route transition
        ├── switcher/                # Home 3D portfolio carousel
        │   ├── PortfolioSwitcher.svelte
        │   ├── card-layout.ts       # Pure math: distance from center -> 3D card pose & parallax
        │   ├── switcher-input.ts    # Pointer drag, wheel scroll, keyboard navigation
        │   └── switcher-animations.ts # Anime.js controller, editor stage-feel bindings, intro/glide/hover
        │
        ├── portfolio-transition/    # Shared-element transition between / and /[trip]
        │   ├── flight-portal.ts     # Fixed floating portal DOM + pending flight state
        │   ├── flight-frame.ts      # Pure per-frame union-box clip-path, cover scale, scrim & shadow math
        │   └── transition.ts        # Anime.js timelines: open, direct-enter, close
        │
        ├── gallery/                 # Trip gallery UI & grid<->viewer handoff context
        │   ├── TripHeroBanner.svelte
        │   ├── PhotoGrid.svelte
        │   └── handoff.svelte.ts    # Typed Svelte 5 createContext for hidden thumbnail & opening preview
        │
        └── viewer/                  # Full-screen photo lightbox
            ├── PhotoViewer.svelte   # Lightbox shell & controller wiring
            ├── ViewerCaption.svelte # Animated caption sidebar & prev/next links
            ├── pager.ts             # Horizontal spring track, slide windowing, flick release
            ├── zoom.ts              # Focal-point zoom & pan-bounds clamping
            ├── hero-flight.ts       # Thumbnail<->viewer flights, pull-down dismiss, grid reveal
            ├── pointer-gestures.ts  # Single-finger drag (page/pan/dismiss), pinch-to-zoom, double-tap
            └── wheel-gestures.ts    # Trackpad swipe + TrackpadMomentumFilter, pinch zoom, vertical toss
```

### Dependency Direction

Dependencies flow strictly downward:

```text
routes/  ──▶  lib/features/  ──▶  lib/content/, lib/media/, lib/motion/, lib/navigation/
```

Shared primitives under `lib/motion/`, `lib/media/`, `lib/content/`, and `lib/navigation/` never import from `lib/features/` or `routes/`.

---

## 3. Data & Image Pipeline

1. **Uploading (`scripts/upload.ts`)**: Processes a local trip folder (`trips/<slug>/` + `trip.json`), generates responsive widths (`[480, 960, 1600, 2400]`) as AVIF (or gain-map JPEGs for HDR photos), computes a dominant color and ~12 px blurred placeholder data URI, strips EXIF/GPS metadata, uploads assets to Cloudflare R2, and updates `manifest.json`.
2. **Loading (`src/lib/content/index.ts`)**: `src/routes/+layout.server.ts` calls `getTrips()`, which fetches `manifest.json` from R2 (cached per server instance for 60 s) and appends any non-overlapping local placeholder trips.
3. **Rendering (`src/lib/media/Photo.svelte` & `images.ts`)**:
   - `images.ts` builds `srcset`, `fallback` (`<= 960w`), layout-accurate `sizes` (`card`, `thumb`, `viewer`), and an inline SVG Gaussian-blur background (`blurred()`) so blur rasterizes once instead of costing GPU work every frame.
   - `Photo.svelte` displays the dominant color + blurred placeholder (or an already-loaded `preview` thumbnail during transitions) with a CSS shimmer sweep. A lightweight listener in `src/app.html` sets `data-loaded` on images as they arrive so fade-ins happen in pure CSS without waking Svelte.
4. **Preloading**:
   - Hovering a grid thumbnail (`PhotoGrid.svelte`) waits 80 ms on mouse pointers (immediate on touch) before preloading its viewer-sized image.
   - `src/routes/[trip]/+layout.svelte` preloads the viewer route JS (`preloadCode('/[trip]/[photo]')`) once the browser is idle.
   - `PhotoViewer.svelte` preloads the immediately adjacent (`prev` and `next`) full-resolution photos.

---

## 4. Feature Walkthrough

### Screen 1 — Portfolio Switcher (`src/lib/features/switcher/`)

- **`card-layout.ts`** contains pure geometry with named `CARD_FALLOFF` constants. Given a card's continuous `offsetFromCenter` (`cardIndex - stripPosition`), `computeCardPose()` outputs `{ visible, x, z, rotateY, scale, opacity, blur, zIndex, parallaxX }`. `applyCardPose()` writes those styles to the DOM.
- **`switcher-input.ts`** handles horizontal pointer dragging (locking axis after 6 px slop, smoothing velocity, suppressing accidental link clicks after drags), step-based mouse/trackpad wheel navigation (`WheelStepper` for crisp 1-tick = 1-portfolio stepping with trackpad threshold & momentum filtering), and keyboard shortcuts (`ArrowLeft`, `ArrowRight`, `Home`, `End`, `Enter`).
- **`switcher-animations.ts`** mounts the Anime.js controller:
  - Exposes `stageFeel` via `utils.set(...)` so side card scale, blur, opacity, depth, tilt, parallax, and spacing can be tuned live in `@animatorkit/editor`.
  - Glides `trackProxy.position` smoothly when snapping or stepping, animates active metadata swaps, handles hover lift on desktop pointers, and plays the entrance timeline (`Switcher intro`).
- **`PortfolioSwitcher.svelte`** renders the stage, ambient color wash, height-reserved metadata slot (using hidden `.sizer` elements so changing taglines never shifts the stage), and navigation rail.

### Transition 1 — Cover Card ↔ Hero Banner (`src/lib/features/portfolio-transition/`)

When navigating between `/` and `/[trip]`, `src/routes/+layout.svelte`'s `onNavigate` hook kicks off a shared-element flight:

1. **`startOpenPortfolio(slug)`** (leaving `/`): Measures the active card frame and its cropped cover image, creates a `position: fixed` floating portal (`flight-portal.ts`) matching the exact pixels on screen, hides the original card, and fades out the switcher chrome.
2. **`finishOpenPortfolio(...)`** (mounting `/[trip]`): Measures the target `.hero-banner` rect, mounts the portal onto the **union bounding box** of start and end rects (`flight-frame.ts`), and animates a single `progress` (`0 → 1`) value. Each frame updates only compositor-friendly properties (`clip-path: inset(... round ...)` on the portal, `transform` on the image/scrim/shadow) — zero layout reflows — while cascading the first 12 grid tiles and revealing the banner copy.
3. **`startClosePortfolio(slug)` / `finishClosePortfolio(...)`**: Runs the same portal morph in reverse when returning to `/` (falling back to a soft fade in `+layout.svelte` if the user scrolled past the hero banner).

### Screen 2 — Trip Gallery (`src/lib/features/gallery/`)

- **`src/routes/[trip]/+layout.svelte`** owns the gallery so it stays mounted while a photo viewer is open above it.
- **`handoff.svelte.ts`** uses Svelte 5's typed `createContext` (instead of module-level `$state`, keeping SSR request-safe) to share:
  - `hiddenThumbId`: reactive `$state` telling `PhotoGrid.svelte` which thumbnail to hide (`visibility: hidden`) while that photo is flying.
  - `setOpenedPhoto()` / `takeOpenedPhoto()`: one-shot handoff of the clicked photo ID and its already-loaded thumbnail URL.
- **`TripHeroBanner.svelte`** renders the editorial cover banner and exposes element refs to `[trip]/+layout.svelte` for the portal transition.
- **`PhotoGrid.svelte`** uses pure CSS flexbox (`flex: var(--ar) 1 calc(var(--ar) * var(--row))`) for justified equal-height rows with no layout JavaScript.

### Screen 3 — Photo Viewer (`src/lib/features/viewer/`)

The viewer renders at `position: absolute; top: scrollY` over the scroll-locked gallery (using `absolute` instead of `fixed` avoids Safari's floating toolbar tint snapping). Its concerns are cleanly split:

- **`pager.ts`**: Drives the horizontal slide strip in page units via `SpringValue` (an interruptible, velocity-preserving spring) and computes the small visible slide window (`lo..hi` plus one neighbor on each side) so distant photos aren't kept in the DOM.
- **`zoom.ts`**: Pure focal-point zoom and pan-clamping math. `zoomAroundAnchor()` keeps the pixel under the user's pinch midpoint or double-tap stationary while scaling; `clampTransformToBounds()` keeps edges inside the padded slide frame (with optional rubber-band overscroll during active drags).
- **`hero-flight.ts`**:
  - Flies the viewer's `.shot` image from/to its grid thumbnail via Anime.js `waapi.animate()` launched with `createSpringEase('hero', projectedVelocity)`.
  - Manages pull-down-to-dismiss visual feedback (shrinking the photo and fading `--veil`, backdrop, and caption) and springs back if cancelled.
  - Scrolls the hidden gallery under the viewer (`revealThumbnailInGrid`) so the target thumbnail is centered before the closing flight starts.
- **`pointer-gestures.ts`**: Disambiguates single-finger drags (horizontal paging, zoomed panning, or vertical pull-to-dismiss), two-finger pinch-to-zoom (which springs back on release for a quick closer look), and double-tap zoom.
- **`wheel-gestures.ts`**: Handles trackpad horizontal swipes (using `TrackpadMomentumFilter` to ignore fading macOS inertia while immediately accepting a fresh swipe), `ctrl + wheel` trackpad pinch zoom, zoomed panning, and vertical two-finger toss-to-dismiss.
- **`ViewerCaption.svelte`** & **`PhotoViewer.svelte`**: Thin UI components wiring these modules together with keyboard shortcuts (`Escape`, `ArrowLeft`, `ArrowRight`).

---

## 5. Motion & Math Primitives (`src/lib/motion/`)

The app uses three complementary animation mechanisms, all sharing the same SwiftUI-style `(response, damping)` spring presets in `src/lib/motion/physics.ts`:

1. **CSS `linear()` springs (`springCSS`)**: Pre-sampled 60-step CSS `linear()` easings injected as `--spring-hero`, `--spring-ui`, and `--spring-pop` custom properties in `src/routes/+layout.svelte` for zero-JS UI transitions (back button, captions, pull-cancel snapback).
2. **Interruptible `SpringValue` (`physics.ts`)**: A 4 ms sub-stepped harmonic oscillator used by the photo viewer's horizontal pager so rapid swipes and arrow keys carry momentum naturally.
3. **Anime.js v5 (`animate`, `createTimeline`, `waapi.animate`, `utils.set`)**: Powers the switcher choreography, cover-to-banner portal morphs, and viewer hero flights.

---

## 6. Developer & AI Tooling Conventions

- **Anime.js Editor (`@animatorkit/editor`)**:
  - `editor.config.json` scans `.ts` files under `src/`.
  - Keep all Anime.js calls in `.ts` files (never inline in `.svelte`) with unique, literal `id` strings and inline literal parameters so edits made in the visual editor can be saved straight back to source.
  - `src/hooks.server.ts` and `src/lib/dev/editor.ts` load the editor in development only; production builds strip it completely.
- **Svelte 5 & AI Workflows**:
  - [AGENTS.md](../AGENTS.md) documents both Anime.js Editor rules and Svelte MCP usage.
  - `.agents/skills/` and `.claude/skills/` contain Svelte's official `svelte-code-writer` and `svelte-core-bestpractices` skills; `.claude/agents/svelte-file-editor.md` defines the dedicated Svelte file editor subagent.
  - Validate Svelte changes with `npm run check`, `npm run build`, and `npx -y @sveltejs/mcp svelte-autofixer <file> --svelte-version 5.57.3`.
