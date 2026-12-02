---
"loopzero-sdk": minor
---

`jsonIdentityStore` reads an identity file in the older `{ identity: { publicKey, privateKey } }` shape and rewrites it as `{ publicKey, privateKey }` on load. Legacy `sent` / `received` counters in that file are merged into `options.sequencesFile`, keeping the higher counter per peer. Content that cannot be used (not JSON, no key pair, a key that is not a raw X25519 key, a public key that does not match the private key, legacy counters with nowhere to go) throws `A2AIdentityFileError` (code `a2a_identity_file_invalid`) naming the file and leaves it unchanged; no new key is generated in its place. Loads now take a lock file per identity file, so separate processes are coordinated when `proper-lockfile` is installed.
