# Contributing to TermFlow Lite & Agent IDE

Thank you for your interest in contributing to TermFlow!

## Development Workflow

1. Fork the repository and create a feature or fix branch (`feature/<name>` or `fix/<name>`).
2. Install dependencies with `npm install`.
3. Run the app locally:
   - Lite edition: `npm run dev`
   - Agent IDE edition: `npm run dev:ide`
4. Keep commits small, focused, and descriptive.

## Verification Before Opening a Pull Request

Please make sure all checks pass before submitting:

```bash
npm run typecheck
npm test
npm run build
```

For UI changes, verify both dark and light themes and narrow window layouts.

## Code Guidelines

- Use TypeScript strict mode; avoid `any` unless strictly necessary.
- Never use native `alert()`, `confirm()`, or `prompt()` dialogs - always use in-app modals or toasts.
- Keep secrets out of renderer state, logs, and `settings.json`.
