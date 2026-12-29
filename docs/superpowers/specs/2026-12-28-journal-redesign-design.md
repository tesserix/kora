# Roamie journal-first redesign

Approved mockup: `.superpowers/brainstorm/40284-1798410718/content/all-screens-v1.html` (32 screens, iOS and Android).

## Intent

Roamie stops being "another AI trip planner". The trip journal and the city-stamp passport are the core: a trip fills a journal as it happens and ends as a keepsake (shareable passport, optional printed book later). Translate, money, nearby and SOS are the tools that make the app useful during the trip.

## Decisions made by the owner

- Journal and passport first; the AI planner is a supporting feature and is deferred (planner screens marked Later).
- Keep the working name Roamie. Name, logo and app icon are decided later.
- Palette: aubergine `#2B1433` text, plum `#6A2F7A` accent, citron highlight `#E5F263` (bright `#E2F23A` only for tiny accents), lavender paper `#F1EAF6`, tomato `#B8321C` (SOS and stamps), fern `#23704B`.
- No screen has a full or mostly plum background. Plum is for text, buttons, stamps and small accents.
- No tab bar or dock. Home is the trip; tools open from an Ask bar with suggestion chips.
- Android follows Material 3; iOS stays native.
- Each city has its own stamp. Stamps roll up into a shareable passport.
- The route map is part of the trip. The mockup's map art is a placeholder.

## Scope of this build

1. Design system: palette tokens, Young Serif for titles, Caveat for handwriting, restyled shared components.
2. Journal components: stamp, route map, day bookmarks, paper, polaroid, highlight, Ask bar.
3. Navigation: stack instead of tabs. Home is trip-aware (before, during, after).
4. Screens: Home/Today, Day page, Quick add, Stamp earned, Route map, Journals shelf, Passport, Share card, Memory book, Trip end, Print preview. Existing Talk, Money, Nearby, SOS, profile and privacy screens restyled in the new system without changing their behaviour.

## Non-goals

- New backend features. Stamps and journal pages are derived on device from trip data already stored.
- Ordering a printed journal (preview only, marked coming soon).
- Rebrand assets (icon, splash, name).
- AI planner changes.

## Constraints

- Existing behaviour, accessibility and tests stay intact; tests change only where navigation changes.
- Builds for testing run locally (iOS Simulator, local API with auth disabled). No cloud or store builds.
- Dark mode keeps working with a neutral dark palette.

## Builder calls

- Stamp art: hand-drawn SVGs for a few cities; other cities get a generated stamp (shape and colour chosen from the city name).
- Route map: a stylised path with pins in trip order, not a geographic outline, until real map data is added.
- A stamp is earned once a trip day in that city has started.
