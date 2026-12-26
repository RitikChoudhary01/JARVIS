# Contributing to JARVIS

Thank you for contributing to JARVIS!

## Development Setup

1. Fork the repository and create a feature branch from `main`:
   ```bash
   git checkout -b feat/your-feature
   ```
2. Copy `.env.example` to `.env` and configure your local environment variables.
3. Install dependencies:
   ```powershell
   npm install
   pip install -r jarvis_core/requirements.txt
   cd mini-services/voice && npm install && cd ../..
   ```

## Verification Before Opening a PR

Run the Python test suite and TypeScript checks:
```powershell
pytest jarvis_core/tests/ -v
npx tsc --noEmit
npx tsc --noEmit --target esnext --module nodenext --moduleResolution nodenext --allowImportingTsExtensions --skipLibCheck mini-services/voice/index.ts mini-services/voice/ai.ts mini-services/voice/tts.ts mini-services/voice/store.ts mini-services/voice/persona.ts
```

## Security & Hygiene Rules

- **Never commit secrets:** Do not commit `.env`, API keys, bearer tokens (`device-agent/aria_token.txt`), vault keys (`db/.aria-vault-key`), or local `.db` / runtime session files.
- **Respect Safety Boundaries:** Keep confirmation gates on destructive or outbound actions and preserve privacy exclusions (`PRIVACY_EXCLUDED_APPS`).
- **Keep PRs Focused:** Use conventional commit messages (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`) and summarize verification results in your PR description.

## Reporting Bugs

Please open a [GitHub Issue](https://github.com/RitikChoudhary01/JARVIS/issues) using the **Bug Report** template with reproduction steps, service logs, and environment details.
