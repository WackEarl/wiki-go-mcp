# Changelog

## [0.1.0] - unreleased

First packaged version. Not published yet.

- `WIKIGO_MODE=read` (default) exposes `list_pages`, `read_page`, and `search_pages`.
- `WIKIGO_MODE=write` also exposes `create_page`, `save_page`, `move_page`, and `delete_page`.
- Credentials are read from `WIKIGO_URL`, `WIKIGO_USER`, and `WIKIGO_PASSWORD`. Passwords are never logged.
