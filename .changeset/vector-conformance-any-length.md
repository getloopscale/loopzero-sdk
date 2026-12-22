---
'loopzero-sdk': patch
---

`vectorStoreConformanceCases` has two more cases: a query vector of any length scores by cosine, and so does a filtered query whatever the length of the query and the stored vectors. A store that scored by the raw vectors on one search path passed the earlier cases, which used unit vectors.
