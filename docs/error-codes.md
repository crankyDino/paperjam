# Error codes

<!-- Generated from src/errors.ts by `bun run docs:errors`. Do not edit by hand. -->

Every failure the app shows has one of these codes. The code appears under **Details** on a message and in the log (`code=`).

| Code | Severity | Message | What you can do | Actions |
|---|---|---|---|---|
| `E_NOT_PDF` | error | That file isn't a PDF | Check the file type, or export it to PDF first | – |
| `E_PDF_CORRUPT` | error | This PDF is damaged | Try re-saving it from the original app, or "Print to PDF" | open-logs |
| `E_PASSWORD_REQUIRED` | warn | This PDF is password-protected | Enter the password to continue | enter-password |
| `E_PASSWORD_WRONG` | error | Wrong password | Check caps lock and try again | enter-password |
| `E_PERMISSION_DENIED` | error | The file's owner blocked editing | Decrypt it with the owner password first | enter-password |
| `E_OUT_OF_MEMORY` | error | File too large for this browser | Split it into smaller parts, close other tabs, or use a desktop browser | retry |
| `E_WASM_INIT` | fatal | The PDF engine couldn't start | Update your browser. WebAssembly must be enabled | reload |
| `E_WORKER_CRASH` | error | The engine stopped unexpectedly | Your files are safe on your device. Re-open them and retry | retry, open-logs |
| `E_VERIFY_FAILED` | error | Output didn't pass safety checks | Review the report before downloading. Try "Flatten to images" for redaction | open-report |
| `E_REDACT_LEAK` | warn | Redacted text still appears elsewhere | Add boxes over the highlighted matches | show-matches |
| `E_NO_SELECTION` | warn | Nothing selected | Select pages or draw a box first | – |
| `E_BAD_OPTIONS` | warn | Those settings don't work | Check the highlighted settings and try again | – |
| `E_DOWNSAMPLE_UNSUPPORTED` | info | Image compression limited | Lossless compression was applied instead | – |
| `E_UNSUPPORTED_FORMAT` | error | That file type isn't supported here | PDFs open in PDF mode. Images (JPEG, PNG, WebP, GIF, BMP) open in Image mode | – |
| `E_IMAGE_DECODE` | error | This image can't be read | The file may be damaged. Try re-saving it from the original app | open-logs |
| `E_IMAGE_TOO_LARGE` | error | Image too large for this browser | Reduce its size first, or use a desktop browser | – |
| `E_CROP_HIDES_ONLY` | info | Cropped area is hidden, not removed | Use "Remove cropped area" to delete it from the file | – |
| `E_UNEXPECTED` | error | Something went wrong | Retry. If it repeats, download the logs and open an issue | retry, open-logs |
