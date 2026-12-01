# Changelog

## [Unreleased]

### Added

- `PostgresSessionStore` keeps agent sessions in PostgreSQL (`local.sessionStore`), with versioned migrations, `PostgresSchemaTooNewError` on a newer schema, `PostgresSchemaDriftError` on a renamed migration, and a single-writer lease on an advisory lock.
