---
"loopzero-sdk": patch
---

The egress proxy tries every address of a host for requests that carry a credential and for plain HTTP. It used the first one only, so on a machine without IPv6 a host that lists an IPv6 address first could not be reached.
