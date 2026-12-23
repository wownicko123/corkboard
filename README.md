# Corkboard

Photograph a restaurant wine list, say what you are eating, and get three picks: a Safe Bet, an
Adventurous Pick and a Best Value. Add up to three photos for long lists, set a budget, and save the
picks you liked.

It is a static site: plain HTML, CSS and JavaScript, with no server and no build step.

## How the AI works here (and what it costs the site owner: nothing)

There is no API key in this repository and no backend. A visitor can scan a list in two ways:

1. **With their Claude account.** The "Open in Claude" button opens Corkboard as a page hosted by
   Claude. The visitor signs in, allows it once, and scans run on their own Claude account.
2. **With their own Anthropic API key**, entered on this site. The key is stored only in that
   visitor's browser (`localStorage`) and is sent only to `https://api.anthropic.com`; the page's
   Content-Security-Policy blocks requests to anywhere else. They can choose Claude Haiku 5.5
   (faster, lower cost; the default) or Claude Sonnet 5.5. The model ids are at the top of `js/byok.js`.

Either way the scan is paid for by the visitor's own account. The site owner's accounts are never
involved. Saved picks stay in the visitor's browser on their device, separately on each of the two.

## Files

| File | What it does |
|---|---|
| `index.html` | The page shell |
| `styles.css` | The design, light and dark themes |
| `js/byok.js` | The own-key card and the calls to Anthropic's API |
| `js/ai.js` | Prompts, photo preparation, reading and checking the answers |
| `js/app.js` | The steps, results, saved picks and everything you tap |

## Run it locally

    python3 -m http.server 8000

then open http://localhost:8000.

## Publish with GitHub Pages

Settings -> Pages -> Build and deployment -> Source: "Deploy from a branch" -> Branch: `main`,
folder `/ (root)` -> Save. The site appears at `https://<your-username>.github.io/<repo-name>/`.

## Limits

Reading accuracy depends on the photo. Check a pick against the printed list before ordering; the
"See all wines we read" table under the results shows exactly what was read. Typical retail prices
shown on saved picks are rough guides, not live prices.
