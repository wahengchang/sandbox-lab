# Contributing to Sandbox Lab

Read SKILL.md and the validation index first. Target Apple Silicon macOS. Use Node ES modules, two spaces and camelCase. Keep package-lock.json synchronized with the dependency manifest. Reuse Gondolin's official CLI and SDK. Retest the pinned session adapter when changing versions.

Run npm test. Run VM integration tests sequentially on a disposable, trusted project with a verified cache. Never stage .sandbox-lab, personal configuration, raw logs, images, credentials, real project data or drafts. Publish only sanitized reports. Distinguish simulated failures and real integration checks. Preserve the last verified disk and do not discard a lock based only on age.
