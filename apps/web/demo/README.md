# adstools demo (sample data, no backend)

`pnpm --filter @socialflow/web demo:build` bundles the real web pages into one
self-contained file, `apps/web/demo/dist/index.html`, that runs in any browser:

- `navigation.ts` stands in for `next/navigation` (hash routing: `#dashboard-carousel`).
- `backend.ts` answers every API call in the browser with sample data. Link
  detection, platform rules and carousel-ad validation are the real
  `packages/shared` code; publishing, downloads, Meta Ads and storage are simulated.
- Plans and admin setting keys are read from the real sources at build time.

Nothing is sent to any social network. It is for showing the product, not for
testing integrations: the real stack (API, worker, Postgres, Redis, storage) is
tested by `pnpm test` and the CI end-to-end run.
