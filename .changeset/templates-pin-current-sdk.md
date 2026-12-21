---
"loopzero-cli": patch
---

Projects scaffolded by `loopzero-sdk init` depended on `loopzero-sdk` `^0.1.0`, so they installed the 0.1 line instead of the SDK the CLI was built against, and the telegram-bot template pinned `loopzero-gateway` and `loopzero-gateway-telegram` to `^0.1.0` while both are past 0.5 (#192). Every template now depends on `^` plus the SDK version that scaffolds it, and the telegram-bot template asks for `loopzero-gateway` `^0.7.0` and `loopzero-gateway-telegram` `^0.5.1`. Those gateway versions take the bot token as `new TelegramAdapter({ token })` in place of a grammy `Bot`, so the template now passes the token and no longer depends on `grammy`.
