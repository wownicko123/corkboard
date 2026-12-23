# Corkboard

Photograph a restaurant wine list, say what you are eating, and get three picks: a Safe Bet, an
Adventurous Pick and a Best Value. Add up to three photos for long lists, set a budget, and save the
picks you liked.

It is a static site: plain HTML, CSS and JavaScript, with no server and no build step.

## How the AI works here (and what it costs the site owner: nothing)

There is no API key in this repository and no backend. To scan a list, each visitor enters their
**own** Anthropic API key on the page. The key is stored only in that visitor's browser
(`localStorage`) and is sent only to `https://api.anthropic.com`; the page's Content-Security-Policy
blocks requests to anywhere else. Every scan is billed to the visitor's own Anthropic account. The
site owner's accounts are never involved.

Visitors can choose between Claude Haiku 5.5 (faster, lower cost; the default) and Claude Sonnet 5.5.
The model ids live at the top of `js/byok.js`.

Saved picks stay in the visitor's browser on their device.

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
