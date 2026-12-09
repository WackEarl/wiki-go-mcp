# Changelog

## [0.2.1] - unreleased

- Fix npm trusted publishing: remove `registry-url` from the npm publish job in `publish.yml`, ensure npm >= 11.5.1, and check for the GitHub OIDC environment before publishing.
- Check in CI that publish workflows are set up for npm Trusted Publishing via OIDC.

## [0.2.0] - unreleased

- Add `server.json` and `mcpName` in `package.json` for the official MCP Registry (`io.github.WackEarl/wiki-go-mcp`).
- Add a `publish.yml` workflow that publishes the npm package and the MCP Registry entry on a release tag, using GitHub OIDC.
- Validate `server.json` and check that the tag, `package.json`, and `server.json` agree in CI.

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
