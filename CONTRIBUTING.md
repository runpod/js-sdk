# Contributing to js-sdk

Thank you for your interest in contributing. This repository holds the two published JavaScript and
TypeScript packages:

| Package | Contents |
| --- | --- |
| [`runpod-sdk`](packages/runpod-sdk) | The Serverless job client (`run`, `runSync`, `status`, `stream`). |
| [`@runpod/typescript-api-sdk`](packages/typescript-api-sdk) | The typed client for the [Runpod REST v2 API](https://api.runpod.io/v2/docs), generated from its OpenAPI spec. |

## Reporting bugs and suggesting enhancements

Check the [open issues](https://github.com/runpod/js-sdk/issues) first, and open a new one if nothing
matches. The issue forms ask for the package, its version and your Node version, which is what makes a
report reproducible. Security vulnerabilities go to security@runpod.io instead, see
[SECURITY.md](SECURITY.md).

## Development setup

Node.js 20 or newer, pnpm 10, and Python 3.11 for the spec scripts.

```bash
git clone https://github.com/<your-username>/js-sdk.git
cd js-sdk
python3 -m venv .venv && source .venv/bin/activate
python -m pip install -r packages/typescript-api-sdk/scripts/requirements.txt
pnpm install --frozen-lockfile    # also builds @runpod/typescript-api-sdk
```

## Making changes

1. Fork the repository and create a branch from `main`.
2. Make your changes, with tests covering them.
3. Run the checks:

   ```bash
   pnpm check        # @runpod/typescript-api-sdk: generated freshness, spec patch layer,
                     # query contract, typecheck, unit tests, packed package, examples
   pnpm typecheck    # every workspace package
   pnpm test         # every workspace package
   ```

   The package's checks also run one at a time from `packages/typescript-api-sdk/`; see
   [development](packages/typescript-api-sdk/docs/development.md). None of them needs an API key.
   The live catalog smoke test runs only when you opt in with `RUNPOD_LIVE_TESTS=1` and
   `RUNPOD_API_KEY`.

4. Add a changeset for anything user facing:

   ```bash
   pnpm changeset
   ```

   Pick the package, pick patch, minor or major, and write the summary that belongs in the changelog.
   Documentation and tooling changes do not need one.

5. Open a pull request against `main`. CI runs `pnpm check` on Node 20, 22 and 24.

## Generated code

`packages/typescript-api-sdk/src/generated/schema.ts` and `spec/openapi.yaml` are generated. Do not edit
them by hand: CI fails when regenerating produces a diff.

```bash
pnpm spec:check   # compare the vendored spec against production, no credentials needed
pnpm spec:pull    # pull and validate a new spec
pnpm generate     # regenerate the types
```

Spec corrections belong in the reviewed patch layer, `packages/typescript-api-sdk/scripts/fix_spec.py`.
The **Production spec update** workflow pulls the production spec daily and opens the bump PR itself.

## Code style

Prettier settings are in `.prettierrc`, and the types come from the generator, so formatting rarely needs
a decision. Match the surrounding code, and keep public API changes typed rather than cast.

## Getting help

Ask in the [issue tracker](https://github.com/runpod/js-sdk/issues) or on the
[Runpod Discord](https://discord.gg/pJ3P2DbUUq). Thank you for contributing.
