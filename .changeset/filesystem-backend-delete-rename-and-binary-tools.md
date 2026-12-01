---
"loopzero-sdk": minor
"loopzero-sdk-tools": minor
---

Let `apply_patch`, `view_image`, `read_pdf` and `extract_document` run against an injected filesystem backend.

- `loopzero-sdk/filesystem` gains optional backend operations: `deleteFile`, `rename` and `readFileBytes` (`FilesystemOptionalOperations`). Backends that implement only the four abstract methods still compile. `supportsFilesystemOperation` checks for one, and `requireFilesystemOperations` throws `FilesystemUnsupportedOperationError` (code `filesystem_unsupported_operation`) naming the first one missing. `LocalFilesystem` implements all three.
- `createApplyPatchTool`, `createViewImageTool`, `createReadPdfTool` and `createExtractDocumentTool` take an optional `filesystem` provider, the same type the read, write and edit tools take. With it set, every read, write, delete and move goes through the backend and the local disk is not touched. Paths are still confined to `projectRoot` and checked for secret segments, and the size limits are checked against the backend's `stat` and against the bytes it returns. Without it, behaviour is unchanged.
- `apply_patch` returns `read_only` for a read-only backend, with nothing written.
- `loopzero-sdk-tools` now needs `loopzero-sdk` 0.2.0 or later.
