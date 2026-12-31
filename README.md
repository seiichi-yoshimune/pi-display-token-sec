# pi-display-token-sec

A Pi extension that replaces the interactive footer with compact status information:

- live output tokens-per-second appears in the interactive working message while an assistant response is streaming, using provider-reported output counts when available and a conservative streamed-text estimate otherwise;
- `/toks` shows the arithmetic mean of measurable per-response output rates, the measured response count, and their output-token total; responses without a positive duration are skipped.
- the standard footer details: cumulative input/output/cache token counts and cost, context-window usage, cwd/git/session information, and the active model identifier, truncated to its first **48 characters** followed by `...` when it is longer.

The footer does not display a `t/s` rate; live rates are shown only in the working message, formatted to one decimal place.

## Try it

```bash
pi -e ./extensions/display-token-sec/index.ts
```

The extension installs its custom footer on `session_start`. It is intended for the interactive TUI; RPC and print modes do not render a footer. Use `/toks` for a session summary.

## Development

```bash
npm test
```
