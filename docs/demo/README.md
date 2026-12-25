# Browser demo

The [GitHub Pages demo](https://sebastianspicker.github.io/cueq-campus-workforce/) lets visitors
try time recording, booking corrections, and approvals without an account. It
uses the application's own stylesheets, fonts and markup with invented records. The HTML and JavaScript run
entirely in the browser; the demo has no API or database connection.

This demo is in German. The full Next.js application also has English
translations in `apps/web/src/messages/`.

## Run it locally

From the repository root, with Node.js 22.13 or later:

```bash
node scripts/build-pages-demo.mjs
node scripts/verify-pages-demo.mjs
python3 -m http.server 4173 --bind 127.0.0.1 --directory dist
```

Open <http://127.0.0.1:4173/pages-demo/>. No package installation is needed.
Python 3 serves the preview; stop it with `Ctrl-C`.

## What to try

1. On `Woche`, select `Gehen buchen` to record a clock-out, and `Kommen buchen`
   to clock in again. On a small screen, choose a day above the timetable.
2. Open `Buchungen` and select `Korrigieren`. The request appears under
   `Anträge`, `Meine Anträge`.
3. Open `Anträge`, select a request, and approve or reject it. A rejection needs
   a note. The number in the navigation decreases.
4. Change between the light and the dark theme in the top line.

The date and clock are fixed examples. Changes last until you reload or select
`Von vorn beginnen`. Nothing is stored, and no bookings, decisions, or
notifications are sent.

## How it is built

The build script writes `dist/pages-demo/` with the demo's HTML, JavaScript,
CSS, application stylesheets, fonts, and icon. It does not export the Next.js app.

The verification script checks required files, relative asset links, stylesheet
imports, and the presence of interactive controls. It rejects raster images
and known network-request APIs in the demo script. These checks cannot tell
whether controls work or the layout is readable; check those in the browser.

## Publish to GitHub Pages

The [Pages workflow](../../.github/workflows/pages.yml) runs only when manually
dispatched for the default branch. It builds, checks, uploads and deploys
`dist/pages-demo/`; pushes and pull requests do not publish a demo. Select
`GitHub Actions` as the repository's Pages source. Only the deploy job receives
deployment permissions.

After deployment, open the hosted page and try the steps above. Check asset
loading and direct links such as `#antraege`, which must also work under
the repository's `/cueq-campus-workforce/` URL.

## After a visual change

Rebuild and review all three views at desktop and mobile widths. Check both
themes, keyboard navigation, a command search with no results, and the browser
console. Every visible name and record should come from the invented fixtures
in `demo.js` or `index.html`.

Update the [README screenshots](../assets/screenshots/README.md) from clean
initial states without transient notifications. The screenshots belong in the
README; the Pages build serves the interactive interface.
