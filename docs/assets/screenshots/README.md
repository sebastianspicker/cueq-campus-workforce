# Screenshots

The root README uses the images in `demo/`. They were captured from the
[browser demo](../../demo/README.md) in Chromium at 1440 × 1060 pixels, using the
light theme. All visible people and records are invented fixtures from
`docs/demo/`.

| Image                   | Demo route   | Contents                             |
| ----------------------- | ------------ | ------------------------------------ |
| `demo/01-today.png`     | `#woche`     | Week as a timetable, and accounts    |
| `demo/02-bookings.png`  | `#buchungen` | Bookings and an open correction form |
| `demo/03-approvals.png` | `#antraege`  | Waiting requests and an open one     |

## Refresh the tour

Build and serve the demo using its [preview instructions](../../demo/README.md).
Open each route at the dimensions above and reload to restore the initial
records. For the second picture, select `Korrigieren` on the first line. Wait for
the page to render, then capture the viewport.

Check that text is readable, nothing is clipped, and no unrelated tabs or
personal information are visible. Keep the filenames above so README links
continue to work. The demo uses no signed-in session, API, or database.
