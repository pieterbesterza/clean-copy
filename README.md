# Techlinx Clean Copy

Remove private information from a file before you share it. Clean Copy finds ID numbers, bank details, contact details and hidden data, and saves a new copy without them. Your original stays as it is.

It works offline. Files never leave your computer, and there is no account, tracking or advertising.

![Clean Copy with a bank statement open and its private details covered](docs/screenshot.png)

## Download

Get the latest version from [Releases](https://github.com/pieterbesterza/clean-copy/releases/latest).

| System | File |
| --- | --- |
| Windows 10 and 11 | `Techlinx-Clean-Copy-Setup` (installs) or `Techlinx-Clean-Copy-Portable` (runs without installing) |
| Ubuntu, Mint, Debian | the `.deb` file |
| Other Linux | the `.AppImage` file. Allow it to run as a program first. |

The Windows files aren't signed yet, so Windows may show "Windows protected your PC". Choose **More info**, then **Run anyway**. To check a download first, compare it with `SHA256SUMS.txt` in the same release.

## What it does

| File | What is hidden | What is always left out |
| --- | --- | --- |
| PDF | Text on the page, in forms and in scans | Text layer, author, comments, attachments |
| Word, Excel, PowerPoint | Text in the body, tables, headers, notes and links | Author, comments, tracked changes, hidden text, sheets and slides, formulas (their results stay), macros, speaker notes |
| JPG, PNG, WebP | Text found in the picture | Location, camera and other photo details |
| TXT, CSV, JSON, Markdown, logs | Text | |

It looks for South African ID numbers, passports, tax numbers, bank accounts, cards, IBANs, phone numbers, email addresses, street and postal addresses, birth dates, passwords and access keys, and names that follow a label or title.

You can untick anything that should stay, type other words to hide, select text, or draw a box over part of a page.

## Limits

Always look through the clean copy before you send it.

- Most names aren't found automatically. Add them under **Also hide**.
- Text in scans and photos can be misread, and handwriting usually is. Draw a box over anything that was missed.
- Text inside pictures in Word, Excel and PowerPoint files isn't read.
- PDF pages become pictures, so their text can't be selected or searched afterwards.
- It can't open older `.doc`, `.xls` and `.ppt` files. Save them in the newer format first.

## Build it yourself

You need [Node.js](https://nodejs.org) 24 or newer.

```sh
npm ci
npm start          # run the app
npm test           # test the detection rules
npm run test:app   # test the whole app on invented files
npm run dist       # make the installers in release/
```

`src/core` reads, checks and cleans files. `src/ui` is the window. `src/main.cjs` is the only code that touches the disk, and it blocks all network requests.

## Report a problem

Open an [issue](https://github.com/pieterbesterza/clean-copy/issues). Please don't attach real private files. For a security problem, use **Report a vulnerability** on the Security tab.

## Licence

The code is free software under the [GNU General Public License, version 3 or later](LICENSE). The Techlinx name and logo belong to Techlinx and aren't covered by that licence, so use your own name and logo if you publish a changed version. The Archivo font is under the [SIL Open Font License](src/ui/fonts/OFL.txt).

Made by [Techlinx](https://techlinx.co.za).
