# Content sections

One folder per section: `core-java`, `spring-boot`, `kafka`, `aws`, `ai-engineer`, `python`.

- `refresher.md` → the Refresher tab
- `practice.md` → the Practice tab

Then run `pnpm data:sections`. A missing file shows "coming soon" in the app.

Question formats recognized in `practice.md` (see scripts/lib/study-doc.mjs):

- `## Q1: Title ⭐⭐` + `**Prompt:** …` (+ `**Looks for:** …`) then the solution: a live-coding card
- `**Q1 ⭐ Question?**` + `**A:** answer`: a question card
- A `| Question | Answer |` table in a "Rapid-Fire" / "Questions" section: one card per row
- Numbered lists in a "Questions" section with `*(answer)*` at the end of each item
