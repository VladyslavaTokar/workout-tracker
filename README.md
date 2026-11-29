# Workout tracker

A one-file monthly workout calendar (HTML/CSS/JS, no dependencies) made to be embedded in Notion.

- Click a day → add a workout in one click; runs get a sub-type (easy, long, intervals), distance and time, with pace worked out
- Workout types editor: name, emoji picker, colour, default details, pace tracking, sub-types; synced via a "Workout types" database
- Monthly stats: active days, sessions, current and best streak
- Challenges: "every day" or "N times a week" for X days/weeks/months, optionally only certain workout types; progress cards at the top fill in from logged workouts
- Colour picker for workout types and challenges (stored as text, a named colour or #rrggbb)
- Light/dark toggle, editable title

**Live:** https://vladyslavatokar.github.io/workout-tracker/ — paste into Notion with `/embed`.

## Sync with a Notion database

Without a passcode the tracker saves in the browser only (per device).
With one, every workout is a row in a Notion database, so all devices see the same data:

```
tracker page  →  Cloudflare Worker (worker/)  →  Notion API  →  "Workout log" database
```

- The Worker holds the Notion key as a secret, so it never appears in this public repo.
- The embed link carries a passcode: `…/workout-tracker/#key=<passcode>` (keep that link private).
- The tracker keeps a local copy, works offline and sends queued changes when back online.
- Rows added directly in Notion show up in the tracker too.
- Challenges live in a "Challenges" database, workout types in "Workout types" (worker vars `CHALLENGES_DB_ID`, `TYPES_DB_ID`).

Worker secrets: `NOTION_TOKEN`, `PASSCODE` (`wrangler secret put …`). Deploy: `cd worker && npx wrangler deploy`.
