# Design notes: reusable principles (from sites studied Oct 2026)

## illos.dev/library (animated website illustrations)
- One illustration = one idea, told as a tiny before→after story ("a query lands, the nearest cluster lights up"). Write the one-line caption first, then draw it.
- Three consistent styles (shader / HUD / isometric) and sizes (spot / section / page). Pick one style per product and stay in it. Motion should be slow, looping and explanatory, never decorative noise.

## amicro.dev
- Behind a Vercel bot checkpoint, so only the shell was readable: system font stack plus ui-monospace, white/near-black (#0a0a0a) light/dark themes, a single blue link accent (#0070f3 / #3291ff).
- Lesson: a micro-site can feel premium with one accent colour, native fonts, real dark mode and mono for technical detail.

## skill-issue.in (ranked agent-skill library)
- Directory UI: name in bold, one-line value prop, then small mono meta (category, stars, clicks). That scans well, so rank by real usage instead of opinion.
- The skills it lists (frontend-design, taste-skill, design-taste-frontend) all argue the same thing: avoid generic "AI styling" by making deliberate choices on type, spacing and a restrained palette.

## posts.design (curated launch/social post designs)
- Fintech/AI launch visuals (Robinhood, Altitude, Street, Harvey, Resend) are dark, high-contrast, with one bold headline and lots of negative space. Product UI is the hero, often shown in motion.
- Consistent metadata and formats (1:1, 16:9, 4:5) per post. Design the OG image and demo clip at those ratios from the start.

## Applied in Hermes Invoice Agent (v3, "paper and ink")
- Point of view: a receipt book on a desk, with no particular place. Paper #f3eee4, sheet #fcfaf5, ink #1a1814, and one accent, stamp red #b3301a. Green #2d6a3e is used only for PAID. The grain, hard shadows, hand-drawn circle and "online" dot are gone.
- Type: Fraunces for headings and names, JetBrains Mono for figures, labels and trace. Tabular numbers. Two weights each.
- Grid: 8px spacing scale, 72px header, 1fr / 360px split, collapsing at 960, 720 and 420.
- Every draft shows the FX line. The header chip shows the rate, whether it is live or fixed, and where it comes from.
- Motion is limited to the stamp landing and the toast, both off under prefers-reduced-motion.
- Every list has skeleton, empty and error-with-retry states. There is a skip link, a visible focus ring and AA contrast.
