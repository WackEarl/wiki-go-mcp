# wiki-go-mcp

stdio [MCP](https://modelcontextprotocol.io/) server for [Wiki-Go](https://github.com/leomoon-studios/wiki-go). It signs in with a Wiki-Go account and exposes page tools over standard input and output. The mode is selected with `WIKIGO_MODE`.

## Tools

### `WIKIGO_MODE=read` (default)

| Tool | Description |
| --- | --- |
| `list_pages` | List the wiki pages the account can see (path and title). |
| `read_page` | Read a page as Markdown. |
| `search_pages` | Full-text search; returns title, path, and excerpt. |
| `list_comments` | List comments on a page (id, author, timestamp, Markdown content). |
| `read_comment` | Read one comment by id (from the page comment list). |
| `add_comment` | Add a Markdown comment to a page. |

In read mode, `read_page` converts the rendered HTML to Markdown when the account cannot access the raw source (typical viewer role). `add_comment` is included because Wiki-Go lets any authenticated account comment, including a viewer.

### `WIKIGO_MODE=write`

All of the read tools, plus:

| Tool | Description |
| --- | --- |
| `create_page` | Create a new page. Fails if the page already exists. |
| `save_page` | Replace the Markdown of an existing page. |
| `move_page` | Move or rename a page and its subpages. |
| `delete_page` | Permanently delete a page, including subpages, versions, and comments. |
| `delete_comment` | Delete a comment. Wiki-Go allows this only for administrator accounts; an editor account is rejected. |

In write mode, `read_page` returns the Markdown source when the account is allowed to use it (typical editor or admin role). Treat write tools as privileged: `delete_page` and `delete_comment` cannot be undone. The homepage path `/` is sent to the comment API as `pages/home`.

## Environment variables

| Variable | Required | Description |
| --- | --- | --- |
| `WIKIGO_URL` | yes | Base URL of the Wiki-Go instance, for example `https://wiki.example.com`. |
| `WIKIGO_USER` | yes | Wiki-Go username. |
| `WIKIGO_PASSWORD` | yes | Wiki-Go password. |
| `WIKIGO_MODE` | no | `read` (default) or `write`. |

Passwords are never written to logs or error messages. After a failed login the server waits 60 seconds before trying again, so Wiki-Go is less likely to lock the account.

## Run with npx

Requires Node.js 20 or later.

```bash
WIKIGO_URL=https://wiki.example.com \
WIKIGO_USER=your-username \
WIKIGO_PASSWORD=your-password \
WIKIGO_MODE=read \
npx -y wiki-go-mcp
```

For write access, set `WIKIGO_MODE=write` and use an account that can edit pages.

## MCP client config

Example for a client that starts MCP servers from a JSON config (Claude Desktop, Cursor, and others use a similar shape):

```json
{
  "mcpServers": {
    "wiki-go": {
      "command": "npx",
      "args": ["-y", "wiki-go-mcp"],
      "env": {
        "WIKIGO_URL": "https://wiki.example.com",
        "WIKIGO_USER": "your-username",
        "WIKIGO_PASSWORD": "your-password",
        "WIKIGO_MODE": "read"
      }
    },
    "wiki-go-write": {
      "command": "npx",
      "args": ["-y", "wiki-go-mcp"],
      "env": {
        "WIKIGO_URL": "https://wiki.example.com",
        "WIKIGO_USER": "your-editor-username",
        "WIKIGO_PASSWORD": "your-editor-password",
        "WIKIGO_MODE": "write"
      }
    }
  }
}
```

## MCP Registry

The server is prepared for the official [MCP Registry](https://registry.modelcontextprotocol.io/) under the name `io.github.WackEarl/wiki-go-mcp`. [`server.json`](server.json) describes the npm package and its environment variables. The npm package carries the matching `mcpName`, which lets the registry verify that the package belongs to this server.

Pushing a release tag `vX.Y.Z` runs [`.github/workflows/publish.yml`](.github/workflows/publish.yml). It checks that the tag, `package.json`, and `server.json` use the same version, publishes `wiki-go-mcp` to npm through npm trusted publishing (GitHub OIDC), and then publishes `server.json` to the MCP Registry (GitHub OIDC). No registry tokens are stored in the repository.

## Development

```bash
npm ci
npm test
```

The tests start a local Wiki-Go mock and drive the server over stdio. They do not need a real wiki.

## License

MIT
