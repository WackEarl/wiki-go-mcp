# Changelog

## [0.2.0] - unreleased

- Add comment tools, matching the Wiki-Go comment API:
  - `list_comments` and `read_comment` in both modes (`GET /api/comments/{path}`).
  - `add_comment` in both modes (`POST /api/comments/add/{path}`), because any authenticated Wiki-Go account may comment.
  - `delete_comment` in write mode only (`DELETE /api/comments/delete/{path}/{id}`). Wiki-Go accepts this only for administrator accounts.
- The homepage is sent to the comment API as `pages/home`.

## [0.1.0] - unreleased

First packaged version. Not published yet.

- `WIKIGO_MODE=read` (default) exposes `list_pages`, `read_page`, and `search_pages`.
- `WIKIGO_MODE=write` also exposes `create_page`, `save_page`, `move_page`, and `delete_page`.
- Credentials are read from `WIKIGO_URL`, `WIKIGO_USER`, and `WIKIGO_PASSWORD`. Passwords are never logged.
