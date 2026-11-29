# Contributing

Thank you for helping Riley grow.

## Project Contributors

Riley is built and maintained by the core **NovaForge** contributors:

<table>
  <tr>
    <td align="center" width="220">
      <a href="https://github.com/shivasharma12342012-commits">
        <img src="https://avatars.githubusercontent.com/u/293064515?v=4&s=200" width="115" height="115" alt="Shiva Sharma profile picture" /><br />
        <sub><b>Shiva Sharma</b></sub>
      </a><br />
      <sub><code>@shivasharma12342012-commits</code></sub><br />
      <sub>Co-Founder &amp; Lead Developer</sub>
    </td>
    <td align="center" width="220">
      <a href="https://github.com/snghprabhjot6-ops">
        <img src="https://avatars.githubusercontent.com/u/306808678?v=4&s=200" width="115" height="115" alt="Prabhjot Singh profile picture" /><br />
        <sub><b>Prabhjot Singh</b></sub>
      </a><br />
      <sub><code>@snghprabhjot6-ops</code></sub><br />
      <sub>Co-Founder &amp; Maintainer</sub>
    </td>
  </tr>
</table>

## Before changing code

1. Open an issue describing the bug or proposal.
2. Check `docs/PROJECT_STATUS.md` so new documentation does not overstate current capability.
3. Keep existing source and branch history intact unless a change explicitly requires migration.

## Development workflow

1. Create and activate a Python virtual environment.
2. Install `requirements.txt`.
3. Make a focused change.
4. Add or update automated tests.
5. Run `python -m pytest`.
6. Update the changelog and status documentation when behavior changes.

## Code expectations

- Keep conversation providers behind the backend interface.
- Avoid shell execution with user-provided input.
- Validate environment settings and fail with a clear message.
- Never commit secrets, credentials, local history, recordings, or user data.
- Keep macOS behavior working and avoid platform assumptions in shared modules.
- Mark unverified Windows behavior honestly.
- Distinguish implemented, tested, environment-dependent, and planned features.

Licensing and external contribution terms have not been declared. Discuss substantial contributions with the maintainer before investing significant work.

For graphical UI changes, run `npm ci --ignore-scripts`, `npm run check`, and `npm test` with Node.js 18+. These DOM tests complement API tests; they do not replace visual or physical audio checks. Keep frontend assets self-contained and escape model content by rendering it as text.
