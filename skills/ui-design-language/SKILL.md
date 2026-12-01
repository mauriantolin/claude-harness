---
name: ui-design-language
description: Default UI design language (one ink, squircles, seven springs, skeletons, plain copy) with component recipes. Use when building or restyling a dashboard, SaaS screen, settings page, onboarding or landing page in a project without its own design system.
---

# UI Design language

White squircle surfaces on a quiet grey stage, one ink, one spring family. Derived from `oa-design` (MIT, [ATTRIBUTION.md](ATTRIBUTION.md)).

**Precedence:** the user's instruction > the project's own design system (tokens, theme, component library, `CLAUDE.md`, `.agents/routing.md`) > this skill > library defaults. Fill gaps; never overwrite an identity the project has. It sits on shadcn/ui's token contract and leaves motion primitives to `transitions-dev` ([integration](references/integration.md)).

## Rules

1. **One ink.** Every neutral is `--ink` mixed to a fixed percentage (borders 12%, hover 5%, inputs 14%). Never a second grey.
2. **Two layers.** A white frame holding a recessed grey inset; the page gap between plates is the only divider. No horizontal rules.
3. **Squircles for surfaces, pills for actions.** A `rounded-lg` rectangle is a foreign component.
4. **Seven named springs** ([catalog](references/catalog.md)). Never an eighth.
5. **Chrome never waits.** Layout renders at once; data swaps in from a pixel-matched skeleton, by blur.
6. **Weight 300-500**, no bold; hierarchy from size, color, spacing. Data in `tabular-nums`.
7. **One accent**, for primary actions and the primary chart line. Semantic colors tint text, never fill.
8. **States are pills or strips** that live as long as the state; one-off outcomes are toasts that retire alone.
9. **Copy:** sentence case, buttons say what happens, errors name cause and way out ([copy](references/_copy.md)). Real content, never lorem.
10. **Floor:** focus rings, `role="status"`, `aria-hidden` decorations, `prefers-reduced-motion`, no horizontal scroll.

## Start

No token block in the project: drop [`_root.css`](references/_root.css) into the global stylesheet. Then read only what the surface needs:

- Tokens, color, type, radius, shadow: [`_tokens.md`](references/_tokens.md). Page layout: [`_layout.md`](references/_layout.md). Landing: [`_landing.md`](references/_landing.md). Motion: [`_motion.md`](references/_motion.md). Patterns in prose: [`_components.md`](references/_components.md).
- Recipes (type-checked source): [card](references/01-squircle-card.md), [button](references/02-button.md), [dropdown](references/03-dropdown.md), [tabs](references/04-tab-bar.md), [modal](references/05-modal.md), [multi-step dialog](references/06-multi-step-dialog.md), [skeleton](references/07-skeleton.md), [notice strip](references/08-notice-strip.md), [floating pill](references/09-floating-pill.md), [toast](references/10-toast.md), [header morph](references/11-header-morph.md), [scroll reveal](references/12-reveal.md).
