# notion-drive-sync

A [Notion Worker](https://developers.notion.com/docs/workers) that syncs Google Drive with Notion — automatically, continuously, with full document content.

## What it does

| Capability | Direction | Trigger |
|---|---|---|
| `driveSync` | Drive → Notion | Automatic, every hour |
| `exportPageToDrive` | Notion → Drive | On-demand (AI agent or CLI) |
| `searchDrive` | Search Drive files | On-demand |
| `readDriveFile` | Read any Drive file | On-demand |
| `uploadToDrive` | Upload content to Drive | On-demand |

**Drive → Notion sync** creates a Notion database where each row is a Drive file with:
- Full text content in the page body (Google Docs, Sheets as CSV, text files, chat exports)
- Metadata: name, link, type, modified date, owner, size, source folder
- Automatic file type classification and emoji icons
- Recursive subfolder scanning
- Runs every hour with no manual intervention

**Notion → Drive export** lets you push any Notion page to Drive as a markdown file via the Notion AI agent ("export this page to Drive") or the CLI.

## Prerequisites

- Node.js >= 22
- A Notion workspace with [Custom Agents enabled](https://www.notion.so/?target=ai)
- A Google Cloud project with the Drive API enabled
- OAuth 2.0 credentials (Web application type)

## Setup

### 1. Clone and install

```bash
git clone https://github.com/samihalawa/notion-drive-sync.git
cd notion-drive-sync
npm install
```

### 2. Create Google OAuth credentials

1. Go to [Google Cloud Console](https://console.cloud.google.com/apis/credentials)
2. Enable the **Google Drive API**
3. Create an **OAuth 2.0 Client ID** (Web application type)
4. Add `https://www.notion.so/workers/oauth/callback` as an authorized redirect URI
5. Copy the Client ID and Client Secret

### 3. Configure and deploy

```bash
# Login to Notion
ntn login

# Set your Google credentials
ntn workers env set GOOGLE_CLIENT_ID=your-client-id
ntn workers env set GOOGLE_CLIENT_SECRET=your-client-secret

# Optional: specify Drive folders to sync (comma-separated folder IDs)
# If omitted, syncs recent files across all of Drive
ntn workers env set DRIVE_FOLDER_IDS=folder-id-1,folder-id-2

# Deploy
ntn workers deploy

# Complete OAuth flow
ntn workers oauth start googleDriveAuth
```

### 4. Verify

```bash
# Check sync status
ntn workers sync status

# Test a tool
ntn workers exec searchDrive -d '{"query": "meeting notes", "maxResults": 5}'
```

## Configuration

All configuration is via environment variables — no code changes needed:

| Variable | Required | Description |
|---|---|---|
| `GOOGLE_CLIENT_ID` | Yes | GCP OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | Yes | GCP OAuth client secret |
| `DRIVE_FOLDER_IDS` | No | Comma-separated folder IDs to sync. If empty, syncs all recent Drive files. |

### Finding a Drive folder ID

Open the folder in Google Drive. The URL looks like:
```
https://drive.google.com/drive/folders/1zSLWLEkoKolBlQ9xxmZn_8VFA_ECeWgV
                                        ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
                                        This is the folder ID
```

## Usage

### Automatic sync (Drive → Notion)

Once deployed, the `driveSync` runs every hour automatically. It creates a "Google Drive Sync" database in your Notion workspace. Each file appears as a row with its full content in the page body.

### Export a Notion page to Drive

Tell the Notion AI agent: *"Export this page to Google Drive"*

Or via CLI:
```bash
ntn workers exec exportPageToDrive -d '{
  "pageId": "your-page-id",
  "folderId": "target-drive-folder-id",
  "existingFileId": null
}'
```

### Search Drive from Notion

Tell the Notion AI agent: *"Search my Drive for meeting notes"*

### Read a Drive file

Tell the Notion AI agent: *"Read the content of Drive file [filename]"*

## How it works

```
Google Drive                    Notion Workers                  Notion
    |                               |                              |
    |  ---- driveSync (hourly) ---> |  --- upsert pages ---------> |
    |       list files              |      with full content        |
    |       extract content         |      metadata + markdown      |
    |                               |                              |
    |  <-- exportPageToDrive ------ |  <--- read blocks ---------- |
    |       upload .md file         |       from Notion page       |
    |                               |                              |
```

## Capabilities

### `driveSync` (sync)
- **Schedule**: Every 1 hour
- **Mode**: Replace (full refresh each cycle)
- **Content**: Extracts text from Google Docs, Sheets (CSV), Slides, plain text, markdown, JSON, code files
- **Media**: Links back to Drive for images, videos, audio, archives
- **Limits**: Files > 5MB are linked, not extracted. Content truncated at 80K chars.

### `exportPageToDrive` (tool)
- Reads all blocks from a Notion page
- Converts to markdown (headings, lists, todos, code, quotes, callouts, dividers)
- Uploads as `.md` file to Drive
- Can create new or update existing files

### `searchDrive` (tool)
- Full-text search across all Drive files
- Returns name, type, link, modified date

### `readDriveFile` (tool)
- Reads any Drive file's text content
- Exports Google Workspace files as plain text
- Truncates at 50K chars

### `uploadToDrive` (tool)
- Upload any text content as a file to Drive
- Supports create and update operations

## Development

```bash
npm run check    # Type-check
npm run build    # Compile
ntn workers deploy  # Deploy to Notion
```

## License

MIT
