---
'loopzero-sdk': patch
---

`maxDelegationDepth` on a subagent now bounds the whole chain below it. A child declared with `maxDelegationDepth: 1` refuses its own delegation to a grandchild with `MaxDelegationDepthError` before the grandchild starts. Before, each subagent checked only its own limit, so a grandchild that kept the default of 3 ran and made its model request anyway. (#119)
