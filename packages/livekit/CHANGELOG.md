# loopzero-livekit

## 0.1.7

### Patch Changes

- The peer range of `loopzero-sdk-tools` takes every 0.x version from 0.10.

## 0.1.6

### Patch Changes

- Updated dependencies [[`85991e8`](https://github.com/getloopscale/loopzero-sdk/commit/85991e831adddc3171a08add52d5149709cf3ec5)]:
  - loopzero-sdk-tools@0.10.0

## 0.1.5

### Patch Changes

- Updated dependencies [[`58db23c`](https://github.com/getloopscale/loopzero-sdk/commit/58db23ce48268c29682e462c1517dbd6860a951b)]:
  - loopzero-sdk-tools@0.9.0

## 0.1.4

### Patch Changes

- Updated dependencies [[`19abfc9`](https://github.com/getloopscale/loopzero-sdk/commit/19abfc954cd4da5613cc268a4e3bfb200e93db02)]:
  - loopzero-sdk-tools@0.8.0

## 0.1.3

### Patch Changes

- [`f5ebff0`](https://github.com/getloopscale/loopzero-sdk/commit/f5ebff087b09b0b3add4ecd9fcaf1d75803d171f) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - Type declarations are now emitted by tsup's `dts` option: each entry point ships one bundled `.d.ts` and one `.d.cts`, in place of the per-module declaration tree the build wrote before. Every subpath and condition in `exports` still resolves to its types. A deep import into a declaration file under `dist/` that is not an `exports` entry no longer resolves.
  
  `loopzero-sdk` no longer ships the `docs/` directory, so `node_modules/loopzero-sdk/docs/harness-capability-map.md` and `docs/error-codes.md` are gone, and the package READMEs no longer point at them.

## 0.1.2

### Patch Changes

- Updated dependencies [[`d67a346`](https://github.com/getloopscale/loopzero-sdk/commit/d67a346d4ee40d926b710fd2b34e74c54386ef1c)]:
  - loopzero-sdk-tools@0.7.0

## 0.1.1

### Patch Changes

- Updated dependencies [[`4d42589`](https://github.com/getloopscale/loopzero-sdk/commit/4d42589abdaece7e2c96daeba1417bd60d333dba)]:
  - loopzero-sdk-tools@0.6.0

## 0.1.0

### Minor Changes

- [`0c5d569`](https://github.com/getloopscale/loopzero-sdk/commit/0c5d56959f97a57a790b99e55159542de802a97b) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - An agent in a LiveKit room, in the new package `loopzero-livekit` ([#51](https://github.com/getloopscale/loopzero-sdk/issues/51)). `createLiveKitWorker` sends a realtime voice into a room by its name, where it hears one person and answers on a track of its own. `bridgeLiveKitRoom` does the same for a room you already connected.

### Patch Changes

- Updated dependencies [[`5170eda`](https://github.com/getloopscale/loopzero-sdk/commit/5170eda91f46c7da1b6d9e589a63ad38bbd315bb), [`36795b1`](https://github.com/getloopscale/loopzero-sdk/commit/36795b111c50653f386e7918ebe43857106d345d)]:
  - loopzero-sdk-tools@0.5.0
