# Corkboard

[![Buy me a coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/nickgardnei)

Photograph a restaurant wine list, say what you are eating, and get three picks: a Safe Bet, an
Adventurous Pick and a Best Value. Add up to three photos for long lists, set a budget, and save the
picks you liked.

It is a static site: plain HTML, CSS and JavaScript, with no server and no build step.

## How the AI works here

There is no API key in this repository. A visitor can scan a list in three ways:

1. **Free scans, nothing to set up.** The site calls a small scanner service run by the site owner
   (`https://corkboard-wine-k7x2.netlify.app/api/scan`, source in `scanner/`). It asks a low-cost Claude
   Haiku model through Netlify AI Gateway, so that service holds no API key either. It only accepts
   requests from this site, only runs Corkboard's own three prompts, and has daily caps per visitor
   and for the whole site. The owner pays for these scans from their Netlify credits.
2. **With their Claude account.** "Open in Claude" opens Corkboard as a page hosted by Claude; scans
   then run on the visitor's own Claude account.
3. **With their own Anthropic API key**, entered on this site. The key is stored only in that
   visitor's browser (`localStorage`) and sent only to `https://api.anthropic.com`.

The page's Content-Security-Policy allows requests to the scanner service and to Anthropic's API and
nowhere else. Saved picks stay in the visitor's browser on their device.

To switch the free scanner off, set `FREE_API` to `''` at the top of `js/byok.js`. To change its daily
caps, set `READS_PER_VISITOR_PER_DAY`, `READS_PER_DAY`, `CALLS_PER_VISITOR_PER_DAY` or `CALLS_PER_DAY`
as environment variables on the Netlify project and redeploy it.

## Files

| File | What it does |
|---|---|
| `index.html` | The page shell |
| `styles.css` | The design, light and dark themes |
| `js/byok.js` | The free scanner, the own-key card and the calls to Anthropic's API |
| `scanner/` | A copy of the scanner service's code (it is deployed on Netlify, not from this repo). `npm run build` bundles `src/scan.mjs` and its libraries into the one file Netlify runs |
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
