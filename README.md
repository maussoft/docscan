# docscan

docscan scans paper with the camera of your phone or computer, in the browser:
[maussoft.com/docscan](https://www.maussoft.com/docscan/). It finds the paper,
cuts it out, makes it straight, takes the shadows off and saves a PDF. It is
[scan4win](https://github.com/maussoft/scan4win) for the web.

![docscan on a phone](screenshot.png)

Nothing is sent anywhere. The pictures stay on your device, and after the first
visit docscan works without a connection. It can be installed as an app.

## Features

- On a phone or a tablet Scan opens the camera app: take a photo of a sheet of
  paper, and docscan makes a page of it.
- On a computer the webcam is watched: put a sheet of paper under it and hold
  still, and docscan takes the picture by itself. It takes several and makes
  one sharp page of them.
- Photos that you took before: with Import, by dropping them on the window, or
  by pasting. The way the phone was held is taken into account.
- Finds the paper in a photo, cuts it out, makes it straight and takes the
  shadows off.
- Color, grayscale, or black and white, at 100 to 600 dpi. The default is color
  at 150 dpi.
- Guesses the size of the paper: A3, A4, A5, A6, Letter or Legal.
- Turn and crop, drag the corners of the paper, move and delete pages, with
  undo and redo.
- Saves a PDF with all pages, or a PNG file for every page (in a ZIP file when
  there are more), with the downloads of the device. Share gives the file to
  another app instead.
- Copies a page to the clipboard.
- Works offline, also when installed as an app on a phone or a computer.
- Follows the light and dark mode of the device.

## Using it

On a phone: put a sheet of paper on something of another colour than the
paper, tap Scan and take a photo of it with the camera app. docscan finds the
paper in the photo and adds the page. Tap Scan again for the next sheet.

On a computer: click Scan and allow the camera. Put a sheet of paper under it,
on something of another colour. A line shows where docscan sees the paper. When
the picture is still, the line turns green, docscan counts to a hundred
percent, and the page is added. Put down the next sheet, or click Done. Take
Picture takes the picture at once, and with "The camera takes pictures by
itself" off in Settings it is the only way.

Every page is added to the same document, until you tap New. Save makes the
file, under the name that shows or the one that you type. The pages are kept in
memory only: save them before you close docscan. New does not throw pages away
that were not saved: it saves them first. Delete takes a page away.

When the paper was not found well, Corners shows the photo with the four
corners. Drag them to where they belong and tap Apply.

To install docscan, use Install in Settings, or the menu of the browser (on an
iPhone: Share, then Add to Home Screen).

## Browsers

Chrome, Edge and Firefox of the last years, and Safari 16.4 or newer. docscan
needs module workers, OffscreenCanvas and CompressionStream, and it tells so
when they are missing. The camera and the service worker only work on a secure
page: https, or localhost.

It was tried in Chromium on a desktop, with a film as webcam, and also as a
phone: at its size, with a finger for a mouse, and with a photo in the place of
the camera app (see `npm run e2e`). It was not tried yet on real phones.

## How it differs from scan4win

There are no scanners: a browser cannot reach them. There is no update check
either: a newer docscan is fetched by the browser when there is a connection,
and used from the next visit (or at once, when nothing was scanned yet). What
is new is the layout for a phone, where the camera app takes the photo, Share,
and installing as an app.

A webcam is asked for pictures of 1920 by 1080, and a photo of more than 12.6
million pixels is made smaller, as in scan4win. To spare memory docscan
collects fewer pictures of a webcam for a page when they are large.

## How it is made

The part of scan4win that does the work, `internal/scan`, has no user
interface. docscan has that part again in TypeScript, in `src/scan`, file by
file and function by function. Everything else is new: `src/worker` runs it in
web workers, `src/app` is the window, and `src/sw.js` is the service worker.
There is no framework and no bundler: the TypeScript compiler writes ES modules
to `web/js`, and `web` is the whole site, 0.3 MB.

There are two workers of the same script. One watches the webcam, the other has
the document and makes the pages and the files. So the webcam goes on looking
while a page is made.

Compiling the Go code to WebAssembly was tried first, because then it would not
have to be written again. In V8 it ran 3 to 4.5 times slower than the same Go
code as a native program (making a black and white page: 5.3 seconds against
1.1). The same loops in TypeScript run about as fast as native Go (a color page
at 150 dpi: 0.35 seconds against 0.37).

The Go code is still here, in `internal`, as the reference. `npm run fixtures`
runs it on drawn photos and films and keeps what it makes in `test/fixtures`,
and `npm test` checks that the TypeScript makes the same: the corners of the
paper to a twentieth of a pixel, and the pages but for a rounding difference in
at most two pixels per thousand. That test data is 365 MB and is made again on
every run, so it is not in the repository. `scripts/sync-scan.sh` copies a
newer `internal/scan` from a checkout of scan4win next to this one;
`internal/SCAN4WIN_COMMIT` tells which one it is now.

## Development

It needs Node.js 22 or newer, and Go for the tests.

```
npm install
npm run dev       # compiles on every change, serves http://localhost:8080/docscan/ without a service worker
npm run build     # compiles, and makes web/sw.js with the list of files to keep
npm run serve     # serves what was built, with the service worker
npm test          # compares src/scan with the reference in Go
npm run e2e       # tries all of it in Chromium without a window
```

`npm run e2e` imports photos, edits a page and saves a PDF, then stops the
server and does it again from what the service worker kept, with a film of a
sheet of paper as the webcam, and once more as a phone. It needs Chromium or
Chrome, ffmpeg, ImageMagick and pdfinfo. With `-- --shots` it keeps pictures of the window in
`test/tmp/shots`.

To try a build on a phone without putting it on a server, connect an Android
phone with USB debugging and run `adb reverse tcp:8080 tcp:8080`: then
`http://localhost:8080/docscan/` on the phone is the server on the computer,
and counts as a secure page.

`npm run icons` makes the PNG icons of `web/img/logo.svg`, with Inkscape.

## Putting it on a server

Run `npm run build` and copy the folder `web` to the server, as `/docscan/`.
Every address in it is relative, so another folder works too.

For maussoft.com, which is made by Hugo, `./release.sh` does it: it builds,
runs the tests, puts `web` in the place of `static/docscan` in the checkout of
the site next to this one, commits that folder there and runs
`git push production`.

The service worker is `sw.js`. Its version is made of the content of all files,
so a browser sees a new build by itself. The server should not let browsers
keep `sw.js` for long.

## License

MIT, see [LICENSE](LICENSE). The icons of the buttons are
[Fluent UI System Icons](https://github.com/microsoft/fluentui-system-icons) by
Microsoft, also MIT: see `src/app/icons.ts`.
