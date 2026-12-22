---
"loopzero-sdk": patch
"loopzero-storage-mysql": patch
---

`MysqlSessionStore` compares agent ids exactly (#222). The `agent_id` columns were text in `utf8mb4_bin`, which ignores trailing spaces, so `"x"` and `"x "` read and wrote one history. They are now `VARBINARY(2048)`, and tables created by 0.1.1 are converted on first use. `sessionStoreConformanceCases` checks that ids differing only by case or trailing spaces are different agents.
