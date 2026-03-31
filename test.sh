#!/usr/bin/env bash
set -euo pipefail

echo "=== Testing Google Drive Notion Worker ==="
echo ""

# List files (requires OAuth to be completed first)
echo "--- listDriveFiles (search for 'OULANG') ---"
ntn workers exec listDriveFiles --local -d '{"query": "OULANG", "folderId": null, "maxResults": 5}'

echo ""
echo "--- listDriveFolders (root level) ---"
ntn workers exec listDriveFolders --local -d '{"parentFolderId": null, "query": null}'

echo ""
echo "--- readDriveFile (replace FILE_ID with a real ID from above) ---"
echo "  ntn workers exec readDriveFile --local -d '{\"fileId\": \"FILE_ID\", \"exportFormat\": null}'"

echo ""
echo "--- syncNotionPageToDrive (replace PAGE_ID and FOLDER_ID) ---"
echo "  ntn workers exec syncNotionPageToDrive --local -d '{\"pageId\": \"PAGE_ID\", \"folderId\": \"FOLDER_ID\", \"format\": \"markdown\"}'"

echo ""
echo "=== Done ==="
