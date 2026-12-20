---
'loopzero-sdk': patch
---

The subscription SSE encoder treats a carriage return as a line ending, as the client's parser does. A tracked id or an event name with a CR now throws `TypeError` before the event is sent; the id used to reach the client cut at the CR, so a reconnect resumed from the wrong cursor. Data and comment lines also split at a CR, so a comment can no longer add an `id:` field to its event. (#186)
