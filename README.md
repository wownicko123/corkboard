# Corkboard

[![Buy me a coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/nickgardnei)

Photograph a restaurant wine list, say what you are eating, and get three picks: a Safe Bet, an
Adventurous Pick and a Best Value. Add up to three photos for long lists, set a budget, and save the
picks you liked.

It is a static site: plain HTML, CSS and JavaScript, with no build step. The optional free scanner is
a separate small service.

## How the AI works here

There is no API key in this repository. A visitor can scan a list in three ways:

1. **Free scans, nothing to set up.** The site calls a small scanner service run by the site owner
   (`https://corkboard-wine-k7x2.netlify.app/api/scan`, source in `scanner/`). It asks a low-cost Claude
   Haiku model through Netlify AI Gateway, so that service holds no API key either. The owner pays for
   these scans from their Netlify credits, so the service limits what can be spent (see below).
2. **With their Claude account.** "Open in Claude" opens Corkboard as a page hosted by Claude; scans
   then run on the visitor's own Claude account.
3. **With their own Anthropic API key**, entered on this site. The key is stored only in that
   visitor's browser (`localStorage`) and sent only to `https://api.anthropic.com`.

The page's Content-Security-Policy allows requests to the scanner service and to Anthropic's API and
nowhere else. Fonts come from this site, not from a font service.

**What leaves the device.** To read a list and suggest wines: the photos, the dish, the preferences and
budget chosen, and the local currency. When a pick is remembered: that wine's name, vintage and list
price, to fetch its description. With free scans this goes to the scanner service, which passes it to
Anthropic's Claude and stores none of it; with an own key it goes straight to Anthropic.

**What stays on the device.** Saved picks, an own key, and the list that was last read with its dish and
picks (for six hours, so reopening the page does not cost another scan). Photos are never kept.

## What limits the cost of free scans

- **Daily caps** for each visitor (6 scans, 40 requests) and for the whole site (40 scans, 200 requests).
  One scan covers up to three photos read within ten minutes. A scan that brings no answer is given back.
- **A monthly budget** in Netlify credits (250 by default). The most a request can cost is set aside before
  Claude is called and replaced by the real cost afterwards, so spending on Claude cannot pass the budget.
- The counts are read with strong consistency and written conditionally, so quick repeat requests cannot
  slip past a limit, and a request is refused if the counter cannot be reached.
- Requests must come from this site's address and open like one of Corkboard's three prompts. That keeps
  casual use out, but both can be imitated outside a browser, so the limits above are the real protection.

The limits are environment variables on the Netlify project: `READS_PER_VISITOR_PER_DAY`, `READS_PER_DAY`,
`CALLS_PER_VISITOR_PER_DAY`, `CALLS_PER_DAY`, `CREDITS_PER_MONTH`, and `PERIOD_START_DAY` (the day of the
month on which the Netlify billing period starts). Redeploy the project after changing one. To switch free
scans off on the page, set `FREE_API` to `''` at the top of `js/byok.js`.

## Install on a phone

The website can be added to a phone's home screen and then opens like an app.

- **iPhone or iPad:** open the site in Safari, tap Share, then Add to Home Screen.
- **Android:** open the site in Chrome and tap "Install app" at the foot of the page, or use the browser menu.

Without a connection the app still opens and saved picks can be read; scanning needs the internet.
On iPhone and iPad the installed app may keep its own storage, separate from Safari, so picks saved in
the browser may not appear in it. Safari can also delete a website's saved data after a week without a
visit, unless it is on the home screen. "Save a backup" and "Restore from a backup" on My picks cover both.

## Files

| File | What it does |
|---|---|
| `index.html` | The page shell |
| `styles.css` | The design, light and dark themes |
| `js/byok.js` | The free scanner, the own-key card and the calls to Anthropic's API |
| `scanner/` | A copy of the scanner service's code (it is deployed on Netlify, not from this repo). `npm run build` bundles `src/scan.mjs` and its libraries into the one file Netlify runs |
| `js/ai.js` | Prompts, photo preparation (straightening a tilted page, cutting, compressing), reading and checking the answers |
| `js/photo-check.js` | Warns, before a scan is spent, when a photo looks too dark, blurry or small |
| `js/app.js` | The steps, results, saved picks and everything you tap |
| `js/install.js` | Registers the service worker and shows the install hint (website only) |
| `sw.js` | Service worker: network first, with a saved copy for slow or lost connections |
| `manifest.webmanifest`, `icons/` | Name, colours and icons used when the site is installed |
| `og.png` | The picture shown when the site's link is shared |
| `fonts/` | Besley and Atkinson Hyperlegible Next, under the SIL Open Font License (licences included) |

## Run it locally

    python3 -m http.server 8000

then open http://localhost:8000.

## Publish with GitHub Pages

Settings -> Pages -> Build and deployment -> Source: "Deploy from a branch" -> Branch: `main`,
folder `/ (root)` -> Save. The site appears at `https://<your-username>.github.io/<repo-name>/`.

## What else it does

- **Sensible labels.** Whenever both prices can be read, the Best Value costs no more than the Safe Bet.
- **Show the waiter.** One tap fills the screen with the wine's name, vintage, price and where it is on the list.
- **They've run out of it.** Swaps in another wine for the same role and keeps the missing one out of every later pick.
- **How to say it.** A built-in list of about 220 grapes, regions and producers; the AI is not asked.
- **Prices by size.** Glass, half bottle and magnum prices are kept apart from the price of a bottle.
- **Share** a pick or the whole set from the results or from My picks.
- **Backup and restore** of saved picks as a file, from My picks.

## Limits

Reading accuracy depends on the photo. A tilt of up to about ten degrees is straightened; a page turned on its
side, or curved in a menu holder, is not. Check a pick against the printed list before ordering; the
"See all wines we read" table under the results shows exactly what was read. Typical retail prices
shown on saved picks are rough guides, not live prices.
