---
"loopzero-rag": patch
---

The LanceDB vector store now works with index names longer than 128 characters on `@lancedb/lancedb` 0.42 (#230). It kept names of up to 200 characters as table names, and LanceDB 0.42 refuses table names longer than 128, so `upsert` failed with "Table name cannot be more than 128 characters long". A longer name now maps to a table named after it with a hash, as names with other characters already did. An index with a name of 129 to 200 characters created before this version, which only worked on LanceDB older than 0.42, is not read under its old table name; LanceDB 0.42 cannot open that table either.
