# loopzero-rag

## 0.1.23

### Patch Changes

- Updated dependencies [[`09c27a8`](https://github.com/getloopscale/loopzero-sdk/commit/09c27a875d47c6c1b9c7ee73ecd3250bcd7f5974), [`a69fb42`](https://github.com/getloopscale/loopzero-sdk/commit/a69fb42716195c8d361e1f05c2912afab5b937f5)]:
  - loopzero-sdk@0.27.0

## 0.1.22

### Patch Changes

- Updated dependencies [[`a185718`](https://github.com/getloopscale/loopzero-sdk/commit/a1857186756ae14fa854d847ac551c8ee685b859), [`8a7219b`](https://github.com/getloopscale/loopzero-sdk/commit/8a7219b3a16c1c5b52e2b988f19ed5187186dfca), [`70e56f2`](https://github.com/getloopscale/loopzero-sdk/commit/70e56f249baf47bf403f83eda512a02b0100347f)]:
  - loopzero-sdk@0.26.0

## 0.1.21

### Patch Changes

- Updated dependencies [[`43b9692`](https://github.com/getloopscale/loopzero-sdk/commit/43b969257f956fd852cc8ec212a7a5393ca1a588)]:
  - loopzero-sdk@0.25.0

## 0.1.20

### Patch Changes

- [`b9fba23`](https://github.com/getloopscale/loopzero-sdk/commit/b9fba234412b4b864fd823b4b6c86df8291c38ba) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - The LanceDB vector store now works with index names longer than 128 characters on `@lancedb/lancedb` 0.42 ([#230](https://github.com/getloopscale/loopzero-sdk/issues/230)). It kept names of up to 200 characters as table names, and LanceDB 0.42 refuses table names longer than 128, so `upsert` failed with "Table name cannot be more than 128 characters long". A longer name now maps to a table named after it with a hash, as names with other characters already did. An index with a name of 129 to 200 characters created before this version, which only worked on LanceDB older than 0.42, is not read under its old table name; LanceDB 0.42 cannot open that table either.

## 0.1.19

### Patch Changes

- [`4ff9770`](https://github.com/getloopscale/loopzero-sdk/commit/4ff9770ecde29e57a483a3d6eb8861e68fc7ced8) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - The LanceDB vector store now finds an index in a directory with more than 10,000 tables ([#224](https://github.com/getloopscale/loopzero-sdk/issues/224)). It read only the first 10,000 table names, so an index past them looked missing: `query` returned no matches, `upsert` failed with "Table already exists", and `delete` and `deleteIndex` did nothing. The store now opens the table directly and reads every page of the listing only when that fails.

## 0.1.18

### Patch Changes

- [`6bf6758`](https://github.com/getloopscale/loopzero-sdk/commit/6bf6758ad1949b2081d458092d4d359c8a77f385) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - The LanceDB store reports an engine failure as `VectorStoreError` (backend `lancedb`, with the operation, the index and the engine error as `cause`), as the other vector stores do. It threw LanceDB's own error before.

## 0.1.17

### Patch Changes

- [`4dbc600`](https://github.com/getloopscale/loopzero-sdk/commit/4dbc6005b8c9f24079341e3f75393163feec5cd2) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - A zero vector has no direction, so it has no cosine similarity. `checkVectorDimension` refuses it with `ConfigurationError` (code `vector_zero`), and every store refuses it the same way on `upsert`, before writing any record of the batch, and on `query`. On Redis it gave a `NaN` score, elsewhere a score of 0 or an untyped engine error. `vectorStoreConformanceCases` checks it, and checks that any string works as an index name and keeps its records apart.
  
  New helpers for `VectorStore` backends: `vectorIndexName` keeps an index name the engine takes and maps any other to a safe name with a hash of the whole name; `VectorStoreError` (code `vector_store_failed`, with the operation, the index, the engine error as `cause`, `isRetryable`, and `refusedIds` for a batch refused in part), `vectorStoreCall` to wrap an engine call in it, and `isTransientFailure`.
  
  The LanceDB store of `loopzero-rag` takes any index name: a name LanceDB refuses, such as one with `:` or `/`, gets a table named after it with a hash, inside the store's directory. It refused those names before.
- Updated dependencies [[`4dbc600`](https://github.com/getloopscale/loopzero-sdk/commit/4dbc6005b8c9f24079341e3f75393163feec5cd2)]:
  - loopzero-sdk@0.24.0

## 0.1.16

### Patch Changes

- Updated dependencies [[`171fbbf`](https://github.com/getloopscale/loopzero-sdk/commit/171fbbf1ce8eded9397aaf0ce92b8933bdc247f8), [`a968f13`](https://github.com/getloopscale/loopzero-sdk/commit/a968f13a4969c4f8151ba62dcbae92b8b9636a83), [`248610b`](https://github.com/getloopscale/loopzero-sdk/commit/248610b5f95826deb9f554647b6c01f562aa9ba2), [`e571d39`](https://github.com/getloopscale/loopzero-sdk/commit/e571d39ff3263090aff4f6f6e773f84b706538c9)]:
  - loopzero-sdk@0.23.0

## 0.1.15

### Patch Changes

- Updated dependencies [[`9bc93a2`](https://github.com/getloopscale/loopzero-sdk/commit/9bc93a297d69cc40b382ea2119ecc7d8b5d691cc)]:
  - loopzero-sdk@0.22.0

## 0.1.14

### Patch Changes

- Updated dependencies [[`e7f1c33`](https://github.com/getloopscale/loopzero-sdk/commit/e7f1c33d41813282a095e663b3fc33b389781058), [`da897f3`](https://github.com/getloopscale/loopzero-sdk/commit/da897f3f500359e2d7510c779a4801ff5acbf32d)]:
  - loopzero-sdk@0.21.0

## 0.1.13

### Patch Changes

- Updated dependencies [[`890801b`](https://github.com/getloopscale/loopzero-sdk/commit/890801b4433071f812ab720e5fb508a8b77285ca), [`329731a`](https://github.com/getloopscale/loopzero-sdk/commit/329731a11ef346f08aca25ac0ed66e648ef78828), [`6d58094`](https://github.com/getloopscale/loopzero-sdk/commit/6d580944e4055478a81982ad25b5b5e27c94ceb0), [`33db080`](https://github.com/getloopscale/loopzero-sdk/commit/33db08080936071045457557fc797f70356a6692), [`908b9d8`](https://github.com/getloopscale/loopzero-sdk/commit/908b9d866f4086fcf5416684c11bf45eac45491d), [`600826d`](https://github.com/getloopscale/loopzero-sdk/commit/600826dd5e6508959dd7d116ae95dbe9dced4e7c), [`e9c4dd5`](https://github.com/getloopscale/loopzero-sdk/commit/e9c4dd5f845f2ef3cae1b3b95754ba4f410bca14)]:
  - loopzero-sdk@0.20.0

## 0.1.12

### Patch Changes

- Updated dependencies [[`7ddd4cf`](https://github.com/getloopscale/loopzero-sdk/commit/7ddd4cfc31b5905fa02c6c623311dfddf3eb7d26)]:
  - loopzero-sdk@0.19.0

## 0.1.11

### Patch Changes

- [`f5ebff0`](https://github.com/getloopscale/loopzero-sdk/commit/f5ebff087b09b0b3add4ecd9fcaf1d75803d171f) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - Type declarations are now emitted by tsup's `dts` option: each entry point ships one bundled `.d.ts` and one `.d.cts`, in place of the per-module declaration tree the build wrote before. Every subpath and condition in `exports` still resolves to its types. A deep import into a declaration file under `dist/` that is not an `exports` entry no longer resolves.
  
  `loopzero-sdk` no longer ships the `docs/` directory, so `node_modules/loopzero-sdk/docs/harness-capability-map.md` and `docs/error-codes.md` are gone, and the package READMEs no longer point at them.

## 0.1.10

### Patch Changes

- Updated dependencies [[`9cea112`](https://github.com/getloopscale/loopzero-sdk/commit/9cea11251695913625df7bef385f5c6e7f6932ef)]:
  - loopzero-sdk@0.18.0

## 0.1.9

### Patch Changes

- Updated dependencies [[`5c5dc23`](https://github.com/getloopscale/loopzero-sdk/commit/5c5dc23bab8c37aa2cfe3d648e928781d9a7d6f8), [`f516ff3`](https://github.com/getloopscale/loopzero-sdk/commit/f516ff33a806cd36716259b682c9873fa03982cb), [`bcfcd4c`](https://github.com/getloopscale/loopzero-sdk/commit/bcfcd4cda5e403aa3cb8cac8c578b28464f6359b), [`bcfcd4c`](https://github.com/getloopscale/loopzero-sdk/commit/bcfcd4cda5e403aa3cb8cac8c578b28464f6359b)]:
  - loopzero-sdk@0.17.0

## 0.1.8

### Patch Changes

- Updated dependencies [[`395a830`](https://github.com/getloopscale/loopzero-sdk/commit/395a8306e3bd43ddaec96b1e7318ea84bc9332a6)]:
  - loopzero-sdk@0.16.0

## 0.1.7

### Patch Changes

- Updated dependencies [[`d67c5af`](https://github.com/getloopscale/loopzero-sdk/commit/d67c5afead43d3a46a66ba449e0bb415d868fe60), [`baeb734`](https://github.com/getloopscale/loopzero-sdk/commit/baeb7344707fa6c59bca1d74001c079c62170caf)]:
  - loopzero-sdk@0.15.0

## 0.1.6

### Patch Changes

- Updated dependencies [[`e878b6d`](https://github.com/getloopscale/loopzero-sdk/commit/e878b6d50270bab14b55da77f31a34a0a34b7835), [`41d6299`](https://github.com/getloopscale/loopzero-sdk/commit/41d62998d3191a4967d9603b448b39a4f06f0ed4), [`e878b6d`](https://github.com/getloopscale/loopzero-sdk/commit/e878b6d50270bab14b55da77f31a34a0a34b7835)]:
  - loopzero-sdk@0.14.0

## 0.1.5

### Patch Changes

- Updated dependencies [[`f16c32e`](https://github.com/getloopscale/loopzero-sdk/commit/f16c32e1accd2ee6796e842123ea481049521cb6), [`ce5350e`](https://github.com/getloopscale/loopzero-sdk/commit/ce5350eea4fc84ec3c707911f03cedf497e2e250), [`788faf3`](https://github.com/getloopscale/loopzero-sdk/commit/788faf343802dda91a6d400dd4701dcdd6daf431), [`50dd147`](https://github.com/getloopscale/loopzero-sdk/commit/50dd147648654d4b6efaae3aebdec09b0a192f0f), [`3d2da79`](https://github.com/getloopscale/loopzero-sdk/commit/3d2da799e69c241d9e2f912c049cb816952e31d7), [`b71ef44`](https://github.com/getloopscale/loopzero-sdk/commit/b71ef447cc8b804d421a96a0f959a46b95bbabe9), [`f16c32e`](https://github.com/getloopscale/loopzero-sdk/commit/f16c32e1accd2ee6796e842123ea481049521cb6), [`bedb99e`](https://github.com/getloopscale/loopzero-sdk/commit/bedb99e0357c41272d7f56d3bf50a30b69b1e2b0), [`8adee15`](https://github.com/getloopscale/loopzero-sdk/commit/8adee15cf2df9c87a75cd396eaa219ecc835e188)]:
  - loopzero-sdk@0.13.0

## 0.1.4

### Patch Changes

- Updated dependencies [[`0182eef`](https://github.com/getloopscale/loopzero-sdk/commit/0182eef2d8a8496fb15fdb2a50fcd3e357d398b4), [`f70610d`](https://github.com/getloopscale/loopzero-sdk/commit/f70610d1f20bf3c724b28a793b16f4308eebffdb)]:
  - loopzero-sdk@0.12.0

## 0.1.3

### Patch Changes

- Updated dependencies [[`98bab4d`](https://github.com/getloopscale/loopzero-sdk/commit/98bab4dac7c5dd61daabcd0061861614953feaa0)]:
  - loopzero-sdk@0.11.0

## 0.1.2

### Patch Changes

- Updated dependencies [[`f44d76d`](https://github.com/getloopscale/loopzero-sdk/commit/f44d76dc1d62750614bfc4264aca4f3e264b63c1), [`9a107fc`](https://github.com/getloopscale/loopzero-sdk/commit/9a107fcf0b2211b43697916d1f4bea65893fc279), [`a76ed0d`](https://github.com/getloopscale/loopzero-sdk/commit/a76ed0d76d3b28b057a22633640c484bfc15ec8b), [`4fc45fb`](https://github.com/getloopscale/loopzero-sdk/commit/4fc45fba411d922622a8f8a53b0dd6fb62730e8c), [`3e300e5`](https://github.com/getloopscale/loopzero-sdk/commit/3e300e5fee1514fe2616f4ea52c2039ee893d483), [`8fc8938`](https://github.com/getloopscale/loopzero-sdk/commit/8fc8938a1c31cf362d205906e0283f0a2591fd98), [`ff9ee26`](https://github.com/getloopscale/loopzero-sdk/commit/ff9ee2649e80ed16698c2de9737305c3174cdd84), [`e4814c7`](https://github.com/getloopscale/loopzero-sdk/commit/e4814c77c01e1ae0ed9e5876e05efed310643805), [`de9a32b`](https://github.com/getloopscale/loopzero-sdk/commit/de9a32b8e55e11bb25799c7465d4faaaed4368d3), [`9272dff`](https://github.com/getloopscale/loopzero-sdk/commit/9272dff62507cba38937224d1430d6d0a26883eb), [`71a6ad1`](https://github.com/getloopscale/loopzero-sdk/commit/71a6ad12951c8ead5499893789116e5c0d624abf), [`3595c01`](https://github.com/getloopscale/loopzero-sdk/commit/3595c013bf98568fcdbed1e506522bc15dfc3cb8), [`98e8028`](https://github.com/getloopscale/loopzero-sdk/commit/98e8028e04cfa67e5ea1dfe355869e7624f460ad), [`22deb8c`](https://github.com/getloopscale/loopzero-sdk/commit/22deb8c796df1c7a10f8b511d97acb52ae3b0e54), [`88738dc`](https://github.com/getloopscale/loopzero-sdk/commit/88738dc6fc800942cb1e9cee6bedfc100531b066), [`612cb0a`](https://github.com/getloopscale/loopzero-sdk/commit/612cb0a2594ee7533e77836ba110722ce03670b2)]:
  - loopzero-sdk@0.10.0

## 0.1.1

### Patch Changes

- Updated dependencies [[`5934f2a`](https://github.com/getloopscale/loopzero-sdk/commit/5934f2a6e4238bd68b34c9cd5821474a82b4dd2c), [`3e10aac`](https://github.com/getloopscale/loopzero-sdk/commit/3e10aac641b8a276b5fd14e733a6a08649ee7367), [`984f48b`](https://github.com/getloopscale/loopzero-sdk/commit/984f48b2eb0f776e90b9fdc9b26569242ec3244a), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`dac3b21`](https://github.com/getloopscale/loopzero-sdk/commit/dac3b2144e317b67eb08913688f6000765f64353), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`5934f2a`](https://github.com/getloopscale/loopzero-sdk/commit/5934f2a6e4238bd68b34c9cd5821474a82b4dd2c), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`a28b964`](https://github.com/getloopscale/loopzero-sdk/commit/a28b964b0580127dc1ec6190c531658b9aa6a7ef), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`bd0a356`](https://github.com/getloopscale/loopzero-sdk/commit/bd0a3565cd95e460f6feb42a68257feef9a7924a), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`5934f2a`](https://github.com/getloopscale/loopzero-sdk/commit/5934f2a6e4238bd68b34c9cd5821474a82b4dd2c), [`984f48b`](https://github.com/getloopscale/loopzero-sdk/commit/984f48b2eb0f776e90b9fdc9b26569242ec3244a), [`5934f2a`](https://github.com/getloopscale/loopzero-sdk/commit/5934f2a6e4238bd68b34c9cd5821474a82b4dd2c), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`984f48b`](https://github.com/getloopscale/loopzero-sdk/commit/984f48b2eb0f776e90b9fdc9b26569242ec3244a), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`984f48b`](https://github.com/getloopscale/loopzero-sdk/commit/984f48b2eb0f776e90b9fdc9b26569242ec3244a), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`75e8bc3`](https://github.com/getloopscale/loopzero-sdk/commit/75e8bc3a9f8b1bc6157ba03d6a21f062c31a079a), [`dac3b21`](https://github.com/getloopscale/loopzero-sdk/commit/dac3b2144e317b67eb08913688f6000765f64353), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`dac3b21`](https://github.com/getloopscale/loopzero-sdk/commit/dac3b2144e317b67eb08913688f6000765f64353), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`5934f2a`](https://github.com/getloopscale/loopzero-sdk/commit/5934f2a6e4238bd68b34c9cd5821474a82b4dd2c), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`9074dcb`](https://github.com/getloopscale/loopzero-sdk/commit/9074dcbf0251f5ba3647d3baa918895782132575), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`2e57fa6`](https://github.com/getloopscale/loopzero-sdk/commit/2e57fa6453a0fb4b171d7672b78da1dbd765a21d), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`9074dcb`](https://github.com/getloopscale/loopzero-sdk/commit/9074dcbf0251f5ba3647d3baa918895782132575), [`9074dcb`](https://github.com/getloopscale/loopzero-sdk/commit/9074dcbf0251f5ba3647d3baa918895782132575), [`5934f2a`](https://github.com/getloopscale/loopzero-sdk/commit/5934f2a6e4238bd68b34c9cd5821474a82b4dd2c), [`c08bb7b`](https://github.com/getloopscale/loopzero-sdk/commit/c08bb7b6f9e7241408878a323a1428f5d170ac90), [`9074dcb`](https://github.com/getloopscale/loopzero-sdk/commit/9074dcbf0251f5ba3647d3baa918895782132575), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`d5c2a29`](https://github.com/getloopscale/loopzero-sdk/commit/d5c2a291c8748c3ed30d194894180d1e71b94831), [`00e83f6`](https://github.com/getloopscale/loopzero-sdk/commit/00e83f62b3292c7ecfa5ac5e9bdd21de3a07e8ae), [`dac3b21`](https://github.com/getloopscale/loopzero-sdk/commit/dac3b2144e317b67eb08913688f6000765f64353), [`984f48b`](https://github.com/getloopscale/loopzero-sdk/commit/984f48b2eb0f776e90b9fdc9b26569242ec3244a), [`50c73b7`](https://github.com/getloopscale/loopzero-sdk/commit/50c73b7b801c82423c017e453c44d6b8c6bc5591), [`a28b964`](https://github.com/getloopscale/loopzero-sdk/commit/a28b964b0580127dc1ec6190c531658b9aa6a7ef)]:
  - loopzero-sdk@0.9.0

## 0.1.0

### Minor Changes

- [`896be4f`](https://github.com/getloopscale/loopzero-sdk/commit/896be4fe864afc6424b87f562487f3e7035b9a1c) Thanks [@paulohenriquevn](https://github.com/paulohenriquevn)! - Retrieval for agents, in the new package `loopzero-rag` ([#46](https://github.com/getloopscale/loopzero-sdk/issues/46)). `chunk` splits text, markdown at its headings and source code between declarations. `VectorStore`, a contract in `loopzero-sdk`, has stores in memory, on LanceDB (`loopzero-rag/lancedb`) and on pgvector (`PostgresVectorStore` in `loopzero-storage-postgres`), all with metadata filters. `rerank` reorders matches with your scorer, `extractMetadata` and `modelExtractor` describe passages, and `PassageGraph` reaches passages that look nothing like the question through the ones that do.

### Patch Changes

- Updated dependencies [[`6f2cf9d`](https://github.com/getloopscale/loopzero-sdk/commit/6f2cf9d02979be8f18de47bd5f0c5a5958a443e6), [`ef1c187`](https://github.com/getloopscale/loopzero-sdk/commit/ef1c187953d3380233d2f30806510f019dc7ea68), [`ef1c187`](https://github.com/getloopscale/loopzero-sdk/commit/ef1c187953d3380233d2f30806510f019dc7ea68), [`d03f0b7`](https://github.com/getloopscale/loopzero-sdk/commit/d03f0b72e21d0f2cf938b45a80cb8a4ec7b74ea2), [`92c93b9`](https://github.com/getloopscale/loopzero-sdk/commit/92c93b92712166e3328ffb165eb94ec95d56cbef), [`b4d015d`](https://github.com/getloopscale/loopzero-sdk/commit/b4d015d22dc98f10bf3e926fbf2ff706dd2c4333), [`1b7fb5c`](https://github.com/getloopscale/loopzero-sdk/commit/1b7fb5c5d1e8366e25983427402fac38cd884d73), [`f2842c8`](https://github.com/getloopscale/loopzero-sdk/commit/f2842c88636959e5d25ab73704e35346410f2aef), [`f2842c8`](https://github.com/getloopscale/loopzero-sdk/commit/f2842c88636959e5d25ab73704e35346410f2aef), [`5170eda`](https://github.com/getloopscale/loopzero-sdk/commit/5170eda91f46c7da1b6d9e589a63ad38bbd315bb), [`896be4f`](https://github.com/getloopscale/loopzero-sdk/commit/896be4fe864afc6424b87f562487f3e7035b9a1c), [`896be4f`](https://github.com/getloopscale/loopzero-sdk/commit/896be4fe864afc6424b87f562487f3e7035b9a1c), [`6f2cf9d`](https://github.com/getloopscale/loopzero-sdk/commit/6f2cf9d02979be8f18de47bd5f0c5a5958a443e6), [`569bee0`](https://github.com/getloopscale/loopzero-sdk/commit/569bee026352e12898343dcbe9824200c26e83a2), [`578446c`](https://github.com/getloopscale/loopzero-sdk/commit/578446cfd603520d75c366f10992c57d3f0443fe)]:
  - loopzero-sdk@0.8.0

## [Unreleased]

### Changed

- The LanceDB store takes any index name, mapping one LanceDB refuses to a table named after it with a hash, inside the store's directory. ([#208](https://github.com/getloopscale/loopzero-sdk/issues/208))

### Fixed

- The memory and LanceDB stores refuse a zero vector with `ConfigurationError` on `upsert` and `query`. ([#207](https://github.com/getloopscale/loopzero-sdk/issues/207))
